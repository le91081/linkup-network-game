// 主機上的終端機（Linux 的 bash）：ip / ping / traceroute / nslookup / dig / curl …
import { h, ownKeys, escLine } from './dom.js';
import { fmtIp, parseIp, maskOf, parseMask, sameNet, netOf } from '../engine/ip.js';
import { transact, resolveName, resolveAll, eaiAgain, hasGlobal6, dualStack, dnsQuery, dhcpTrace, arpRows, arpFailRows, clearArp, dhcpLost, dhcpRelease, dhcpRenew, leaseLen, fmtDur, throughput, ifaceMac, connErrno, CONN_ERR, httpExchange } from '../engine/sim.js';
import { traceroute, unrWhy, ADMIN_UNR } from '../engine/traceroute.js';
import { pingStart, pingStep, pingEnd, pingExit, pingOver } from '../engine/pingjob.js';
import { PING_VERSION, parsePing } from './term-ping.js';
import { snmpAsk, oidOf } from '../engine/snmp.js';
import { NEIGH_FAIL, SYN_GIVE_UP, connHangs, connStart, neighHangs, synScheduleOf } from '../engine/connjob.js';
import { jobOf, jobStop } from './jobs.js';
import { linkInfo, portSpeed } from '../engine/model.js';
import { FEC_HOST, fecApplies, fecOper } from '../engine/fec.js';
import { lookupRoute, ipv4llAddr } from '../engine/sim.js';
import { redirectRows, redirectRoute, clearRedirects } from '../engine/redirect.js';
import { pmtu4Rows, clearPmtu4 } from '../engine/pmtu4.js';
import { cacheRows, cacheFlush, ptrName } from '../engine/dns.js';
import { deviceTime, hostZone, hostOnline, hostSkew, parseHostTime, setHostTime } from '../engine/ops.js';
import { dateCmd, strftime } from './term-date.js';
import { SEQ_MAX, seqCmd } from './term-text.js';
import { dircolorsRun } from './term-dircolors.js';
import { UBUNTU_PATH, aliasBuiltin, aliasExpand, assignValue, envBuiltin, envOf, shellOf, splitAssign } from './term-env.js';
import { tzEnv, zoneLine, zoneNames, zoneValid } from '../engine/tz.js';
import { remoteOpen, remoteLogin, remoteSend, remoteAlive, remoteClose, remoteBusy, sshMethods } from '../engine/remote.js';
import { iosSession } from '../engine/ios.js';
import { fortiSession } from '../engine/fortios.js';
import { iosRun, IOS_CMDS, consoleFollow } from './cli.js';
import { counters, onBulk, setTap } from '../engine/wire.js';
import { tcpdumpStart, servName } from './term-tcpdump.js';
import { nftMain, NFTABLES_CONF } from './term-nft.js';
import { ufwMain, isUfwPath, ufwFile, ufwPortOpen } from './term-ufw.js';
import { hostSockets } from '../engine/hostsock.js';
import { ssRun } from './term-ss.js';
import { lsofRun } from './term-lsof.js';
import { nmapRun } from './term-nmap.js';
import { tlsTickets, tlsAlpn } from './nmap-srv.js';
import { ttyKey, ttyReader, readAhead, pasteKeys } from './term-tty.js';
import { RPC_CMDS, RPC_HELP, rpcInstalled, rpcPkg, rpcinfoRun, showmountRun } from './term-rpc.js';
import { procFiles, nodeOf, mountsOf } from '../engine/procfd.js';
import { homeFiles } from '../engine/hostxfer.js';
import { allocPid, bootOf, daemonsOf, hostProcs, loginOf } from '../engine/procs.js';
import { DHCPCD_USAGE, DHCPCD_VERSION, dhcpcdParse, dhcpcdPlan, dhcpcdV4, dhcpcdWhen, dhcpcdDump, duidLlt, keyOf, leaseLive, leaseName, leaseSync, pidPath, v6Facts } from './term-dhcpcd.js';
import { loadAvg, loadText, meminfoLines, memInfo, procTable } from '../engine/proctab.js';
import { psCmd } from './term-ps.js';
import { PROCPS_PROGS, procpsRun } from './term-procps.js';
import { hostnamectlCmd, LSB_RELEASE, lsbRelease } from './term-sysinfo.js';
import { journalctlCmd, journalCtx, journalFollow } from './term-journal.js';
import { dmesgRun, dmesgFollow, kmsgOf, kmsgClear } from './term-dmesg.js';
import { pagerKey, pagerPaint, pagerStart } from './term-pager.js';
import { jrAdd, jrEvents } from '../engine/jrlog.js';
import { bootsOf } from '../engine/journal.js';
import { nmConName, nmConUuid, nmUp, nmView, nmCur, nmPhase, nmGrant, nmWifiEnd, nmWifiStart, wifiFailAfter, NM_DHCP_TIMEOUT, NM_LEAD, NM_DORA, NM_V6, WIFI_JOIN, WIFI_SCAN } from '../engine/netman.js';
import { bootIdOf, dmiOf, machineIdOf, uuidDashed } from '../engine/dmi.js';
import { nameHost } from '../engine/hostname.js';
import { synFloodOn } from '../engine/dos.js';
import { fortiRun } from './forticli.js';
import { transact6, dhcp6Trace, duidOf, iaidOf, addrs6, lft6, privacy6, lookup6, src6For, pmtuRows, clearPmtu, DHCP6_PREF, DHCP6_VALID } from '../engine/sim6.js';
import { parseIp6, fmtIp6, net6 } from '../engine/ip6.js';
import { iperfReport, IPERF_PORT, IPERF_MAX_TIME } from '../engine/iperf.js';
import { rttSamples } from '../engine/latency.js';
import { addrText, gaiText, nextNote, sshFam, sshRemote } from './term-addrs.js';
import { FILTER_PROGS, PIPE_PROGS, exitOf, logPush, parseSleep, setExit, pipeAbort, pipeFilter, pipeFlush, pipeNew, pipeOf, pipeTake, runChain, shellWords, splitPipeline } from './term-pipe.js';
import { arithCmdOf, braceLine, splitTop, parseLoop, loopCtl, isCompound, strayWord, substSpans, varRefs } from './term-loop.js';
import { testCmd } from './term-test.js';
import { arithEval, arithExpand, isArithSub, letCmd } from './term-arith.js';
import { echoText, printfCmd } from './term-printf.js';
import { ttySpans, spanStyle, promptSpans } from './term-ansi.js';
import { IP_HELP, IP_USAGE, ipColorOn, ipColors, ipObject, ipOptions, ipSub, ipUnknownSub, matches } from './term-ip.js';
import { BASH_BUILTINS, BASH_KEYWORDS, HELP_TOPICS, builtinHelp, commandBuiltin, hashBuiltin, isDiskCmd, isExec, normPath, notFoundAdvice, pathSearch, searchForCommand, typeBuiltin, whichCmd } from './term-type.js';
import { xtablesRun, IPT_PROGS, IPT_STDIN } from './term-iptables.js';
import { isGpuSrv } from '../engine/power.js';
import { accounts, getentCmd, groupLines, groupsCmd, HOSTNAME_PROGS, hostnameCmd, hostsLines, idCmd, KERNEL, passwdLines, unameCmd, whoamiCmd } from './term-id.js';
import { ndRows, clearNd } from '../engine/ndp.js';
import { isApiCurl, curlApi, ansibleCmd, fileCmd, netconfCmd, terraformCmd, tfAnswer, tfFileCmd, gitCmd, backupCmd, gitFileCmd, pyCmd } from './term-auto.js';
import { dockerCmd } from './term-docker.js';
import { RDMA_CMDS, RDMA_HELP, envCmd, ipmiCmd, isEcnSysfs, isEnvLine, ncclEnv, rdmaCmd, rdmaEthtoolLines, rdmaShell } from './term-roce.js';
import { NFS_HELP, isNfsLine, nfsCmd } from './term-nfs.js';
import { KERN_HELP, isKernLine, kernCmd } from './term-kern.js';
import { DNSX_HELP, DNSX_SERVER_HELP, isDnsxLine, dnsxCmd } from './term-dns.js';
import { IW_HELP, iwCmd } from './term-iw.js';
import { PATH_CMDS, PATH_HELP, noMacWhy, pathCmd } from './term-path.js';
import { XFER_CMDS, XFER_HELP, xferTools } from './term-xfer.js';
import { sshAuthOpts } from './term-sshkey.js';
import { fcHostCmd, FC_HOST_HELP, hasFc } from '../engine/fc.js';
import { isDnsServer } from '../engine/dns.js';
import { rdmaNics } from '../engine/roce.js';
import { tlsCheck, fmtDate, CORP_CA, PUBLIC_CAS, acmeRenew, certDaysLeft, portainerCert, nameMatch } from '../engine/web.js';
import { dnLine, subjectDn, issuerDn } from '../engine/x509.js';
import { SIM_EPOCH } from '../engine/ops.js';
import { parseCurl, parseUrl, replyFor, loopServe, loopWhy, serverFor, sslUsing, connLine, absLocation, ctrSpeaks, headLines, httpText, writeOut, curlMeter, meterHead, asn1Date, CURL_UA, CURL_VERSION, CURL_HELP, MAX_REDIRS, RETRY_SLEEP_DEFAULT, RETRY_SLEEP_MAX, retryWhy, voutf } from './term-curl.js';
import { ipMtu, jumboCapable } from '../engine/mtu.js';

// ── 電腦與伺服器都是 Linux（終端機是 bash）──
// Windows 的指令打進來：照 bash 的說法「command not found」，再告訴使用者 Linux 上對應的是什麼
const WIN_CMD = {
  ipconfig: 'ip addr 看位址與 MAC、ip route 看閘道、resolvectl status 看 DNS，或 nmcli device show 一次看完（/renew → sudo dhcpcd -n eth0；/release → sudo dhcpcd -k eth0；/displaydns → resolvectl show-cache；/flushdns → resolvectl flush-caches）',
  tracert: 'traceroute <IP 或網域>',
  pathping: 'mtr -r <IP 或網域>（traceroute 加 ping，每一站的掉包率與時間）',
  netsh: 'ip link（MTU）、ip route get <位址>（實際走哪一條）、ip maddr（加入的群播群組）',
  w32tm: 'timedatectl 看時間同步；sudo timedatectl set-ntp true 打開自動校時',
  certutil: 'sudo cp corp-root-ca.crt /usr/local/share/ca-certificates/ 再 sudo update-ca-certificates',
  cls: 'clear',
  getmac: 'ip link',
  ver: 'uname -a 或 cat /etc/os-release',
  dir: 'ls',
};
// net-tools（ifconfig、arp、netstat、route）新的發行版預設沒有裝，已經由 iproute2 的 ip 與 ss 取代
const NET_TOOLS = { ifconfig: 'ip addr', arp: 'ip neigh（清掉：sudo ip neigh flush all）', netstat: 'ss（連線與監聽的埠：ss -tuln、ss -tan；網卡的計數器是 ip -s link）', route: 'ip route', iwconfig: 'iw dev wlan0 link' };
/** date 的格式：Mon Jan  5 09:00:12 CST 2026 */
/** date 預設的樣子（Mon Jan  5 09:00:01 CST 2026）：t 是 deviceTime，時區是這台電腦的 */
const linuxDate = (t) => strftime('%a %b %e %H:%M:%S %Z %Y', t.ms, t.tz);

const HELP = [
  '可用指令（這台是 Linux）：',
  '  ip addr                 網路介面的位址與 MAC（ip a 也可以：物件與子指令只要打開頭；ip -br a 是簡短版、ip -6 a 只看 IPv6、ip -o -4 a 一個位址一行）',
  '  ip -c a                 上色：介面名稱青色、MAC 黃色、IPv4 紫紅色、IPv6 藍色、UP 綠色、DOWN 紅色（-c=auto 只有直接上畫面才上色）',
  '  ip route                路由表與預設閘道（ip r get <位址> 看實際走哪一條；ip r show table local 看自己的位址與廣播；ip rule 看原則路由的規則）',
  '  ip neigh                鄰居表，也就是 ARP 快取：IP 對應到哪個 MAC（sudo ip neigh flush all 清掉）；ip -6 neigh 只看 IPv6 的鄰居（NDP）',
  '  ip -s link              網卡收送了多少封包、有沒有錯誤（sudo ip link set eth0 mtu 9000 改 MTU；ip maddr 看加入的群播群組）',
  '  sudo ip link set dev eth0 address <MAC>   改網卡用的 MAC 位址（ethtool -P eth0 看燒在網卡上的那一個）',
  '  ethtool eth0            速率、雙工、有沒有連線（ethtool -S eth0 看錯誤的計數器）',
  '  nmcli device show       每張網卡的位址、閘道、DNS、DHCP 伺服器與租約一次看完',
  '  nmcli connection show [netplan-eth0]   連線設定；sudo nmcli connection modify netplan-eth0 ipv4.method manual ipv4.addresses <IP/長度> ipv4.gateway <閘道> → sudo nmcli connection up netplan-eth0',
  '  sudo dhcpcd -n eth0     重新向 DHCP 伺服器要一次位址（dhcpcd 10.0.6：soliciting → offered → leased，IPv6 的 RA 與 DHCPv6 也一起）；-k 歸還、-x 停掉、-4 / -6 只做一種、dhcpcd -U eth0 看租約',
  '  ping <IP 或網域>        測試連線（會在場景中播放封包動畫）。一秒送一個，一直送到按 Ctrl+C；-c 次數、-i 間隔、-w 幾秒後結束、-4 / -6',
  '  ping -M do -s 1472 <IP> 送 1472 位元組的資料、設 DF 不可分段：找出路徑上的 MTU（1472 + 28 = 1500；Jumbo Frame 是 8972）',
  '  traceroute <IP 或網域>  顯示封包經過的每一台路由器',
  ...PATH_HELP,
  '  nslookup <網域>        直接向 DNS 伺服器查詢，不經過本機的快取（-type=mx 查郵件伺服器、-type=aaaa 查 IPv6 位址、nslookup <IP> 反查）',
  '  dig <網域> [mx|aaaa]    同上，看得到 TTL 與旗標（dig +short 只印答案、+noall +answer 只印記錄、dig -x <IP> 反查）',
  '  resolvectl status       這台用哪幾台 DNS 伺服器（resolvectl show-cache 看快取、resolvectl flush-caches 清掉、resolvectl query <網域> 經過快取查詢）',
  '  curl http(s)://<主機>[:埠]   開網頁：HTTPS 會驗證憑證（-k 略過、-v 看憑證、-I 只看標頭、-L 跟著轉址）',
  '  curl -O ftp://<主機>/<路徑>  用 FTP 抓檔案（沒寫帳號是 anonymous；-u 帳號:密碼、-T <檔名> 上傳、網址最後是 / 列目錄、-v 看每一句指令）',
  '  wget http(s)://<主機>/<路徑>   下載存成檔案（-O - 印在螢幕上、-q 安靜、-S 看伺服器的標頭、--spider 只確認在不在）；連線逾時會再試（-t 次數）',
  '  wget ftp://<主機>/<路徑>    同上，印出 ==> CWD、RETR 每一步；-O <檔名> 換名字（-O - 印在螢幕上），同名的不蓋掉（存成 檔名.1）',
  '  nc -zv <IP> <埠>        測試某個 TCP 連接埠通不通（telnet <IP> <埠> 也可以）。SYN 沒有回答會停在那裡等重送，Ctrl+C 停止；nc -w 3、curl --connect-timeout 3 只等 3 秒',
  '  ssh <帳號>@<IP>         登入網路設備的命令列（加密）。輸入 exit 登出；telnet <IP> 是明文的，帳號密碼在線路上看得到',
  '  ssh <帳號>@<IP> "<指令>"  只在對方執行這一條、印出結果就回來（加 > 檔名 存成本機的檔案，例如 ssh admin@10.0.99.1 "show running-config" > sw1.cfg）',
  '  snmpwalk -v2c -c <community> <IP> [OID]   用 SNMP 問設備（snmpget 問幾個物件、snmpset 改值；OID 例如 system、ifDescr、sysName.0）',
  '  iperf3 -c <IP 或名稱> [-t 秒] [-R] [-4|-6]   量測到另一台主機的實際傳輸速率（預設跑 10 秒、每秒印一行；-R 反過來：對方送、這台收，也就是下載的方向）',
  '  date / timedatectl      這台電腦的時間、NTP 同步的狀態（sudo timedatectl set-ntp true 打開自動校時；關著的時候 set-time "2026-01-05 09:10:00" 手動改）',
  '  sudo cp corp-root-ca.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates   安裝公司的根憑證（ls /etc/ssl/certs 看信任哪些）',
  '  指令 | grep 字 | wc -l   管線：grep [-i -v -c -n -o -w -E -P -e 樣式 -f 檔案 -A/-B/-C 行數]（grep 是 grep --color=auto 的別名：比對到的字是紅色）、head / tail -n、wc -l、sort [-n -r -u -k -V]、uniq -c、cut -d -f、awk \'{print $2}\'、tee、tr',
  '  ip addr | grep -oP \'inet \\K[\\d.]+\'   只印出比對到的那一段（-P 是 Perl 的樣式：\\d、\\S、(?<=…)、\\K 前面的不算在比對到的字裡）',
  '  指令 > 檔名 / >> 檔名    輸出存成檔案（2>/dev/null 丟掉錯誤訊息、2>&1 錯誤訊息也一起）；echo、history',
  '  a; b · a && b · a || b  指令串：照順序做 / 前一個成功才做 / 失敗才做；echo $? 看上一個指令的結束狀態',
  '  for h in 10.0.20.{11..13}; do ping -c 1 -W 1 $h; done   迴圈（while / until、if … then … fi、[ "$X" = up ] 比較、x=$(指令) 把輸出放進變數）',
  '  echo $((2**10)) · (( i++ )) · let "x = x * 2" · for ((i=1; i<=3; i++)); do …; done   整數算術（64 位元；(( )) 的值是 0 的話結束狀態 1）',
  '  printf "%-8s %5.1f\\n" web-01 12.5 · printf -v x "%03d" 7 · echo -e "a\\tb"   格式化輸出（%s %d %x %f %q %b、%(%F %T)T 時間；格式會重複用到參數用完）',
  '  seq 1 5 · seq -w 01 10   印一串數字（-s 分隔字元、-f \'node%02g\' 格式）；tr a-z A-Z 換字、tr -d 刪字、tr -s \' \' 壓掉重複（接在管線後面）',
  '  ls -l · ll · la · ls --color=always | less -R   列出檔案（ll 是 Ubuntu 的 .bashrc 設好的別名 ls -alF；alias 看全部的別名、alias x=\'指令\' 自己設、unalias 拿掉；dircolors -p 看顏色的設定）',
  '  uname -a · id · groups · whoami   核心的版本；我是誰、在哪些群組（sudo 群組的才能用 sudo）',
  '  hostname -I · getent hosts <名稱> · getent passwd   這台的位址；/etc/hosts 與 DNS 查到的；帳號（cat /etc/passwd、/etc/group、/etc/hosts 也可以）',
  '  type ls · which -a ip · command -v ping · hash   指令是什麼（別名、內建、哪個檔案）、在 PATH 的哪裡；hash 看 bash 記住的程式與用了幾次（PATH 一改就清掉）',
  '  sleep <秒>              等一下再做下一個（sleep 3; curl …；1.5、2m 也可以）：照模擬時間數，Ctrl+C 停止',
  '  clear                   清除畫面',
];

// nc -v 連上的時候印的服務名稱（/etc/services）：查不到的埠印 *
const SVC_NAME = { 20: 'ftp-data', 21: 'ftp', 22: 'ssh', 23: 'telnet', 25: 'smtp', 53: 'domain', 80: 'http', 88: 'kerberos', 110: 'pop3', 111: 'sunrpc', 143: 'imap2', 179: 'bgp', 389: 'ldap', 443: 'https', 445: 'microsoft-ds',
  465: 'submissions', 514: 'shell', 587: 'submission', 636: 'ldaps', 873: 'rsync', 993: 'imaps', 995: 'pop3s', 1433: 'ms-sql-s', 2049: 'nfs', 3306: 'mysql', 3389: 'ms-wbt-server', 5432: 'postgresql', 8080: 'http-alt' };

export function buildTerminal(ctx, body) {
  const { app } = ctx;
  let dev = ctx.dev; // 卡住的連線等到結果的時候，設備的物件可能已經換過一個（復原 / 重做）：見 waitConn
  // 電腦與伺服器都是 Linux：提示字元是「使用者@主機名稱:~$」
  const HOST = nameHost(dev);
  const USER = dev.git || dev.ansible || dev.tf ? 'netops' : dev.docker ? 'admin' : 'user';
  /** 這一次開機的時間（模擬的時鐘；關卡開始以來沒有重新開機過是 null） */
  const bootT = () => { const c = (app.state.dyn && app.state.dyn.clk && app.state.dyn.clk[dev.id]) || {}; return c.boot ?? null; };
  /** /etc/hostname：安裝時寫的是 HOST，hostnamectl 改了記在設備上（dev.sysHost.stat；null 是檔案被刪掉了） */
  const sysH = () => (((app.state || {}).devices || {})[dev.id] || dev).sysHost;
  const ETCHOST = () => { const s = sysH(); return s && s.stat !== undefined ? s.stat : HOST; };
  /** 提示字元的主機名稱：bash 登入時讀的（這一次開機時的 /etc/hostname），之後改了要重新開機才看得到 */
  const PHOST = () => { const s = sysH(), b = bootT(); if (!s || s.at == null) return HOST; return b != null && b > s.at ? s.stat || 'localhost' : s.bootName ?? HOST; };
  // cd 之後跟著變：user@pc:~/Documents$
  const PS = () => (dev.git ? 'netops@backup:~/network-configs$' : `${USER}@${PHOST()}:${xfer.where()}$`);
  const logs = (app.termLog[dev.id] ||= [{ t: `${dev.name} 終端機 — 輸入 help 查看指令`, c: 'dim' }]);
  const hist = (app.termHist[dev.id] ||= []);
  let hi = hist.length;
  const out = h('div', { class: 'term-out' });
  const input = h('input', { class: 'term-input', spellcheck: 'false', autocomplete: 'off', placeholder: 'ping 192.168.1.1' });
  let drawPrompt = () => {}, shown = -1;
  // 一行畫成 DOM：程式印出來的控制序列照終端機的方式顯示（ui/term-ansi.js：顏色、\r、\b、\e[K），顏色的狀態接到下一行；
  // 提示字元照 Ubuntu 的 .bashrc（TERM 是 xterm-256color：user@host 是亮綠色、路徑是亮藍色，PS1 先重設顏色）；模擬的說明（↳）不吃程式留下來的顏色
  const spansOf = (parts) => parts.map((p) => { const css = spanStyle(p.st); return css ? h('span', { style: css, text: p.t }) : p.t; });
  const lineEl = (l, st) => {
    const cls = 'tl ' + (l.c || ''), t = l.t == null ? '' : String(l.t);
    if (/\bcmd\b/.test(l.c || '')) { const ps = promptSpans(t); return { el: ps ? h('div', { class: cls }, ...spansOf(ps)) : h('div', { class: cls, text: t || '\u00a0' }), st: null }; }
    // eslint-disable-next-line no-control-regex
    const ctl = /[\x00-\x08\x0b-\x1f\x7f]/.test(t);
    if (/\bhint\b/.test(l.c || '')) return { el: h('div', { class: cls, text: (ctl ? ttySpans(t, null).t : t) || '\u00a0' }), st };
    if (!ctl && !st) return { el: h('div', { class: cls, text: t || '\u00a0' }), st };
    const r = ttySpans(t, st);
    return { el: r.t ? h('div', { class: cls }, ...spansOf(r.spans)) : h('div', { class: cls, text: '\u00a0' }), st: Object.keys(r.st).length ? r.st : null };
  };
  const draw = () => {
    let st = null;
    out.replaceChildren(...logs.map((l) => { const r = lineEl(l, st); st = r.st; return r.el; }));
    out.scrollTop = out.scrollHeight;
    shown = logs.length;
    drawPrompt();
  };
  const raw = (t, c) => logPush(logs, t, c);
  // 指令接在管線左邊（或 > 檔名）的時候，它印的東西進管線（ui/term-pipe.js），不直接上畫面
  // 正在執行的指令（tap）：從它印的錯誤看出結束狀態（`$?`；ui/term-pipe.js 的 exitOf），程式自己知道的用 setCode 直接給
  let tap = null;
  /** 正在跑的迴圈已經印過的說明（ui/terminal.js 的 runLoop） */
  let loopHints = null;
  const setCode = (n) => { if (tap) tap.code = n; };
  const print = (t, c) => {
    if (tap && tap.hushHints && c === 'hint') return;
    // 迴圈在跑：一樣的說明（↳）只印第一次（每一圈都印的話畫面會被淹掉；不一樣的照印，例如每台主機的 ARP 沒有回應）
    if (c === 'hint' && loopHints) { const k = String(t); if (loopHints.has(k)) return; loopHints.add(k); }
    if (tap && tap.code == null) { const x = exitOf(tap.prog, t, c); if (x != null) tap.code = x; }
    // curl 的進度表已經開始了：錯誤訊息之前先留下最後那一行（0）
    if (tap && tap.beforeErr && c === 'bad' && /^curl: \(\d+\) /.test(String(t))) { const f = tap.beforeErr; tap.beforeErr = null; f(); }
    // curl -s（沒有 -S）：連錯誤訊息都不印 —— 結束狀態照樣記下來；告訴使用者藏起來的是哪一句
    if (tap && tap.quiet && c === 'bad' && /^curl: \(\d+\) /.test(String(t))) {
      if (!tap.quietTold) { tap.quietTold = true; print(`  ↳ -s 讓 curl 連錯誤訊息都不印（這次是「${t}」）：要看到就加 -S（curl -sS）；結束狀態 echo $? 看得到（${exitOf('curl', t, c)}）`, 'hint'); }
      return;
    }
    const p = pipeOf(app, dev.id);
    if (p && p.capturing) pipeTake(p, t, c, raw); else raw(t, c);
  };
  const piped = () => !!(pipeOf(app, dev.id) || {}).capturing;
  /**
   * 程式寫到 stdout 的一段文字（printf、echo）：照換行切成一行一行，最後沒有換行的那一段接著下一個輸出（nonl）。
   * 控制序列原樣留著：終端機畫的時候才照終端機的方式顯示（draw）；進管線、存成檔案的也是原樣
   */
  const emitText = (text) => {
    const xs = String(text).split('\n'), tail = xs.pop();
    xs.forEach((x) => print(x, 'pre stdout'));
    if (tail) print(tail, 'pre stdout nonl');
  };
  // 終端機一行放得下幾個等寬的字（量不出來就是 0）：tracepath / mtr 那種很寬的欄位，面板窄的時候靠它縮短
  const cols = () => {
    if (piped()) return 0; // 輸出不是終端機：程式不知道畫面多寬
    try {
      if (!out.clientWidth) return 0;
      const cs = getComputedStyle(out), g = document.createElement('canvas').getContext('2d');
      g.font = `${cs.fontSize} ${cs.fontFamily}`;
      const w = g.measureText('0'.repeat(40)).width / 40;
      // 還沒有捲軸的時候先留兩個字的位置給它
      return w > 0 ? Math.floor((out.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) / w) - (out.scrollHeight > out.clientHeight ? 0 : 2) : 0;
    } catch { return 0; }
  };
  // 終端機一頁有幾行（ps --headers 每一頁印一次標題；量不出來就當 24 行）
  const rows = () => {
    try {
      const lh = parseFloat(getComputedStyle(out).lineHeight);
      return out.clientHeight && lh > 0 ? Math.max(2, Math.floor(out.clientHeight / lh)) : 24;
    } catch { return 24; }
  };
  const st = () => app.state;
  // TCP 連不上的原因，照 Linux 的 errno（connErrno）：收到對方的 RST 是 Connection refused；路上的路由器回了 ICMP 錯誤的話，
  // network unreachable / no route → Network is unreachable、host unreachable / address unreachable → No route to host、
  // administratively prohibited → IPv4 是 No route to host、IPv6 是 Permission denied；什麼都沒收到（null）才是逾時
  const connErr = (res, v6) => { const e = connErrno(res, dev.id, v6); return e && e !== 'timeout' ? CONN_ERR[e] : null; };
  const connErr6 = (res) => connErr(res, true), connErr4 = (res) => connErr(res, false);
  // 三向交握有完成、對方接著才回 RST（負載平衡器沒有成員可以接）：connect() 其實成功了，要等到讀寫的時候才知道
  const wasReset = (res) => connErrno(res, dev.id) === 'reset';
  const RESET_NOTE = '三向交握有完成（connect 成功），對方接著就把這條連線重設了（RST）：';
  // 路由器回了 ICMP 錯誤訊息：馬上就知道連不上
  const unrHint = (res, v6) => {
    const u = res.unr;
    // IPv6：路由器回的是 ICMPv6 Destination Unreachable
    if (v6) { if (u) print(`  ↳ ${fmtIp6(u.from)}（${st().devices[u.dev].name}）回了 ICMPv6 Destination Unreachable，所以馬上就知道連不上，不用等到逾時`, 'hint'); return; }
    if (u && 'NHA'.includes(u.code)) print(`  ↳ ${fmtIp(u.from)}（${st().devices[u.dev].name}）回了 ICMP Destination Unreachable，所以馬上就知道連不上，不用等到逾時`, 'hint');
  };

  const resolve = (name) => {
    if (parseIp(name) != null) return { ok: true, ip: parseIp(name), hops: [], log: [] };
    return resolveName(st(), dev.id, name);
  };

  // ── connect() 卡住：SYN 送出去之後什麼都沒收到（沒有 SYN-ACK、沒有 RST、也沒有 ICMP 錯誤訊息）。真的終端機會停在那裡：
  //    核心在第 1、3、7、15、31、63 秒重送 SYN，到第 127 秒才放棄（Connection timed out）；程式自己設了期限（nc -w…）就照它的 ──
  /**
   * first：第一次的結果。沒有卡住就原樣回傳；卡住的話先印出原因，再等到有結果（ui/jobs.js 跟著模擬時鐘重送 SYN）、逾時或 Ctrl+C。
   * o = { v6, dst, spec（transact / transact6 的 spec）, run（自己決定怎麼再連一次）, timeout（程式自己的期限，秒）, by（那個期限是怎麼寫的）,
   *       opt（這個工具可以用什麼選項縮短等待）, title（追蹤紀錄的標題）, onAbort（Ctrl+C 之後工具自己印的那幾行）, tail（還沒印完的那一行）, quiet（再試的時候不再說明）,
   *       不是 TCP 的時候（tftp）：hangs（(結果) => 還要不要等）, at / giveUp（自己的重送時間表）, noun（重送的是什麼）, traceOf（(結果) => 給動畫用的那一趟）,
   *       tip（{ flag, text }：第一次卡住時的說明）, giveNote（(w) => 放棄時的說明） }
   * 回傳 { res（最後一次的結果）, aborted, timedOut: 'kernel' | 'app', waited（秒）, retx（重送了幾次）, note（逾時的說明，接在工具自己的訊息後面） }
   */
  const waitConn = (first, o = {}) => {
    // 自己問不到下一站的 MAC：SYN 在核心裡排隊（每秒再問一次 ARP / NDP），問了三次都沒有回答，connect() 才回 EHOSTUNREACH（No route to host）
    const neigh = !o.hangs && neighHangs(first, dev.id);
    if (!neigh && !(o.hangs ? o.hangs(first) : connHangs(first, dev.id, !!o.v6))) return Promise.resolve({ res: first });
    const noun = o.noun || ' SYN';
    // quiet：同一個工具再試一次（wget 的 --tries），原因與說明第一次已經說過了
    if (!o.quiet) {
      print('  ↳ ' + first.reason, 'hint');
      if (neigh) { if (!app.neighTold) { app.neighTold = true; print(`  ↳ 核心還在問 ${o.v6 ? 'Neighbor Solicitation' : 'ARP'}（每秒問一次、問三次）：SYN 在核心裡排隊，${NEIGH_FAIL} 秒後還是問不到，connect() 才會失敗（No route to host）。等的時候可以去把對方開機、接上線`, 'hint'); } }
      else if (o.tip) { if (!app[o.tip.flag]) { app[o.tip.flag] = true; print('  ↳ ' + o.tip.text, 'hint'); } } else if (!app.connTold) {
        app.connTold = true;
        const sch = synScheduleOf(st(), dev.id), when = sch.at.length > 8 ? `${sch.at.slice(0, 8).join('、')}…` : sch.at.join('、');
        print(`  ↳ 連線卡住了（connect 還沒回來）：SYN 送出去之後什麼都沒收到。Linux 會在第 ${when} 秒重送 SYN（封包擷取看得到；net.ipv4.tcp_syn_retries = ${sch.retries}${sch.retries === 6 ? '，sudo sysctl -w net.ipv4.tcp_syn_retries=2 可以改成第 7 秒就放棄' : ''}），到第 ${sch.giveUp} 秒才放棄。不想等就按 Ctrl+C${o.opt ? `，或是用 ${o.opt} 只等 3 秒` : ''}；等的時候可以去改別台設備，下一次重送的 SYN 走的就是改過之後的網路`, 'hint');
      }
    }
    if (app.paused) print(`  ↳ 模擬時間暫停中：按上方的繼續，重送的${o.noun || ' SYN '}才會送出去`, 'hint');
    const waiting = new Promise((done) => {
      const job = connStart(st(), dev.id, { v6: !!o.v6, dst: o.dst, spec: o.spec, run: o.run, timeout: o.timeout, first,
        ...(neigh ? { at: [1, 2], giveUp: NEIGH_FAIL, hangs: (r) => neighHangs(r, dev.id) } : { at: o.at, giveUp: o.giveUp, hangs: o.hangs }) });
      if (o.onAbort) job.onAbort = o.onAbort;
      if (o.tail) job.tail = o.tail; // 還沒印完的那一行：Ctrl+C 的 ^C 回顯在它後面
      job.finish = (w) => {
        dev = st().devices[dev.id] || dev;
        if (w.changed) {
          // 這一次重送有了結果（連上了、被拒絕、收到 ICMP 錯誤訊息）：場景裡播這一趟
          const tr = o.traceOf ? o.traceOf(w.res) : w.res;
          // 等鄰居的那一種：第幾秒再問一次 ARP / NDP 有了回答，排隊的 SYN 這時才送出去
          const what = neigh ? `再問一次 ${o.v6 ? 'Neighbor Solicitation' : 'ARP'}` : `重送的${noun}`;
          app.showTrace(`${o.title || dev.name}（第 ${w.waited} 秒${what}）`, tr.log, tr.hops, tr);
          print(neigh ? `  ↳ 第 ${w.waited} 秒${what}有了回答：排隊的 SYN 這時才送出去` : `  ↳ 第 ${w.waited} 秒${what}（第 ${w.retx} 次重送）有了結果`, 'hint');
        }
        // 問了三次都沒有回答：不是逾時，是 EHOSTUNREACH（結果就是最後那一次問不到的）
        if (neigh && w.timedOut === 'kernel') { w.timedOut = null; w.waited = NEIGH_FAIL; w.note = `問了三次 ${o.v6 ? 'Neighbor Solicitation' : 'ARP'}（${NEIGH_FAIL} 秒）都沒有回答：核心放棄了，connect() 回 EHOSTUNREACH（No route to host）`; }
        else if (w.timedOut === 'kernel') w.note = o.giveNote ? o.giveNote(w) : `等了 ${job.giveUp} 秒，SYN 重送了 ${w.retx} 次都沒有回答：核心放棄了（ETIMEDOUT${job.giveUp !== SYN_GIVE_UP ? `；net.ipv4.tcp_syn_retries = ${job.at.length}` : ''}）`;
        else if (w.timedOut) w.note = `等了 ${w.waited} 秒（${o.by}）${w.retx ? `，這段時間 SYN 重送了 ${w.retx} 次` : ''}，都沒有回答`;
        done(w);
      };
      (app.jobs ||= {})[dev.id] = job;
    });
    draw(); // 指令還在跑：提示字元收起來，輸入框提示 Ctrl+C
    return waiting;
  };
  /** 照模擬時鐘等 secs 秒（coreutils 的 sleep、wget 再試之前的等待）：時間暫停的時候不會往下數，inf 一直等；Ctrl+C 中斷回傳 { aborted: true }。onAbort：接在 ^C 後面印的 [{ t, c }]；abortExit：自己接住 SIGINT 的程式結束的狀態 */
  const sleepSim = (secs, onAbort, abortExit) => {
    if (!(secs > 0)) return Promise.resolve({});
    return new Promise((done) => {
      const job = connStart(st(), dev.id, { at: [], giveUp: secs, first: {}, hangs: () => true, run: () => ({}) });
      if (onAbort) job.onAbort = onAbort;
      if (abortExit != null) job.abortExit = abortExit;
      job.finish = (w) => { dev = st().devices[dev.id] || dev; done({ aborted: !!w.aborted }); };
      (app.jobs ||= {})[dev.id] = job;
      draw(); // 指令還在跑：提示字元收起來，輸入框提示 Ctrl+C
    });
  };
  /**
   * 終端機的輸入佇列（tty 的 read buffer，ui/term-tty.js）：nmap 開著 /dev/tty 的時候（app.nmapTty）打的鍵不顯示、不進輸入框，照按下的模擬時間排在這裡；
   * nmap 結束時還沒讀的留給下一個讀的人 —— 下一個 nmap，不然回到提示字元時 bash 讀（typeAhead）
   */
  const ttyQ = () => ((app.ttyQ ||= {})[dev.id] ||= []);
  const ttyFor = (sudo) => ttyReader(ttyQ(), {
    sudo,
    onOpen: () => { (app.nmapTty ||= {})[dev.id] = true; draw(); },
    onClose: () => { delete app.nmapTty[dev.id]; draw(); },
  });
  /**
   * 接在同一行後面印：wget 的「Connecting to …... 」連線卡住時先印出來，有了結果再改成「… connected.」/「… failed: 原因.」。
   * 那一行可能在畫面上、管線裡（2>&1）或 2> 的檔案裡；找不到（2>/dev/null）就照一般的印
   */
  const amend = (t0, t, c) => {
    const back = (arr, f) => { for (let i = arr.length - 1; i >= Math.max(0, arr.length - 16); i--) if (f(arr[i])) return i; return -1; };
    const p = pipeOf(app, dev.id);
    if (p) {
      const i = back(p.buf, (l) => l.t === t0);
      if (i >= 0) { p.buf[i] = { t, c }; return; }
      const j = back(p.errBuf, (l) => l === t0);
      if (j >= 0) { p.errBuf[j] = t; return; }
    }
    const i = back(logs, (l) => l.t === t0);
    if (i >= 0) { logs[i] = { t, c: c || logs[i].c }; return; }
    print(t, c);
  };
  /** curl 的 --connect-timeout <秒>、-m / --max-time <秒>：連線階段的期限是兩個裡面比較短的那一個。rest 是拿掉這些選項之後的參數 */
  const curlOpts = (args) => {
    const ct = takeSecs(args, ['--connect-timeout']), mt = takeSecs(ct.rest, ['-m', '--max-time']);
    const secs = ct.secs && mt.secs ? Math.min(ct.secs, mt.secs) : ct.secs || mt.secs;
    return { rest: mt.rest, secs, by: ct.secs && secs === ct.secs ? `--connect-timeout ${ct.secs}` : `--max-time ${mt.secs}` };
  };
  /**
   * curl 連不上（照 curl 8.5 的訊息）：只說花了多久，原因（errno）要加 -v 才印。收到 RST 或 ICMP 錯誤訊息是 (7)；
   * 核心重送 SYN 到放棄是 (28)，文字一樣；自己設的期限到了是 (28) Connection timed out after … milliseconds。
   * o = { host（網址裡寫的主機）, shown（實際連的位址）, port, v6, verbose }；w 是 waitConn 的結果
   */
  /** 這一次 curl 傳輸的結果（--retry 用）：{ http（狀態碼）, errno（連不上的原因）, retryAfter（秒）, wrote（寫進 -o 檔案的位元組） } */
  let curlLast = {};
  const curlFail = (res, w, o) => {
    const e = connErrno(res, dev.id, o.v6), ms = (s) => Math.round(s * 1000) + 1 + ((res.sport || 0) % 3);
    curlLast.errno = e;
    if (e === 'reset') print('curl: (56) Recv failure: Connection reset by peer', 'bad');
    else if (w.timedOut === 'app') print(`curl: (28) Connection timed out after ${ms(w.waited)} milliseconds`, 'bad');
    else {
      const from = res.srcIp != null && res.sport ? ` from ${o.v6 ? fmtIp6(res.srcIp) : fmtIp(res.srcIp)} port ${res.sport}` : '';
      if (o.verbose) print(`* connect to ${o.shown} port ${o.port}${from} failed: ${CONN_ERR[e]}`, 'dim');
      print(`curl: (${e === 'timeout' ? 28 : 7}) Failed to connect to ${o.host} port ${o.port} after ${e === 'timeout' ? ms(w.waited || SYN_GIVE_UP) : w.waited ? ms(w.waited) : Math.max(1, Math.round(res.hops.length / 2))} ms: Couldn't connect to server`, 'bad');
    }
    // 路由器回了 ICMP / ICMPv6 的錯誤訊息：馬上就知道連不上
    const u = res.unr;
    if (o.v6 && u) print(`  ↳ ${fmtIp6(u.from)}（${st().devices[u.dev].name}）回了 ICMPv6 Destination Unreachable，所以馬上就知道連不上，不用等到逾時`, 'hint');
    if (!o.v6) unrHint(res);
    print('  ↳ ' + (w.note || `${e !== 'timeout' && e !== 'reset' && !o.verbose ? `${CONN_ERR[e]}（curl 不印原因，加 -v 才看得到）：` : ''}${res.reason}`), 'hint');
  };
  /** 等待被 Ctrl+C 打斷：這個指令到此為止（後面用 && 接的也不做） */
  const stop = () => { draw(); return false; };
  /** 選項後面跟著的秒數：-w 3、--connect-timeout 2.5。回傳 { secs, rest（拿掉這些選項之後的參數） }；names 是選項的名字，glued 是可以黏在一起寫的短選項（-w3） */
  const takeSecs = (args, names, glued) => {
    const rest = [];
    let secs = 0;
    for (let k = 0; k < args.length; k++) {
      const x = args[k], g = glued && x.match(glued);
      if (g && g[1] != null && g[1] !== '') { secs = +g[1] || 0; continue; }
      if (names.includes(x) || g) { secs = +args[++k] || 0; continue; }
      rest.push(x);
    }
    return { secs, rest };
  };

  // ── 遠端登入 (SSH / Telnet)：登入之後，這個終端機打的每一行都送到對方的命令列 ──
  const remote = () => (app.remote ||= {})[dev.id];
  const endRemote = (msg, cls, hint) => {
    delete app.remote[dev.id];
    if (msg) print(msg, cls);
    if (hint) print('  ↳ ' + hint, 'hint');
    // ssh 帶著指令接在管線左邊、還沒輸出就結束了（密碼錯、連線斷了）：後面的程式讀到結尾（wc -l 印 0）
    const pp = pipeOf(app, dev.id);
    if (pp && pp.prog === 'ssh' && !pp.capturing) pipeFlush(app, dev.id, true);
  };
  const askPass = (r) => { r.stage = 'pass'; if (r.conn.proto === 'ssh') print(`${r.conn.user}@${(r.ks && r.ks.host) || r.ip}'s password:`); };
  const banner = (r) => { const b = (st().devices[r.conn.to].mgmt || {}).banner; if (b) { print(''); print(b); print(''); } };

  /** SSH：主機金鑰確認過了，接著驗證自己 —— 手上有金鑰先試金鑰，不行才問密碼（ui/term-sshkey.js） */
  const sshLogin = (r, k) => {
    if (k === 'ok') { if (r.exec) { execOnce(r); return; } banner(r); shell(r); print(''); }
    else if (k === 'phrase') r.stage = 'phrase';
    else if (k === 'pass') askPass(r);
    else endRemote();
  };

  const startRemote = async (line, proto, target, user, timeout, auth) => {
    // ssh 的目的地可以直接寫 IPv6 的位址（ssh admin@2001:db8::1，不用中括號 —— 中括號只有 scp / sftp 要）
    if (proto === 'ssh' && /^\[.*\]$/.test(target)) {
      // 中括號不是位址的寫法：getaddrinfo 把整串當成名稱去問 DNS（沒有 DNS 伺服器就是 Temporary failure in name resolution）
      print(`ssh: Could not resolve hostname ${target}: ${gaiText(resolveAll(st(), dev.id, target))}`, 'bad');
      print('  ↳ ssh 的目的地不用中括號，直接寫位址：ssh ' + (user ? user + '@' : '') + target.slice(1, -1) + '（中括號是 scp / sftp 用來分開位址和路徑的）', 'hint');
      return;
    }
    // ssh -4 / -6：getaddrinfo 只問那一種位址；直接寫了另一種的位址就是 EAI_ADDRFAMILY
    const fam = proto === 'ssh' && auth ? sshFam(auth.rest) || auth.fam : 0, verbose = !!(auth && auth.verbose), host = target.toLowerCase();
    if ((fam === 4 && parseIp6(target) != null) || (fam === 6 && parseIp(target) != null)) {
      print(`ssh: Could not resolve hostname ${host}: Address family for hostname not supported`, 'bad');
      print(`  ↳ 加了 -${fam} 只用 IPv${fam}：拿掉 -${fam}，或改用 -${10 - fam}`, 'hint');
      return;
    }
    // 名稱的 IPv6（AAAA）與 IPv4（A）位址照 RFC 6724 排好，一個一個試（OpenSSH 的 ssh_connect_direct、telnet 的 tn() 都這樣）
    const r0 = proto === 'ssh' || parseIp6(target) == null ? resolveAll(st(), dev.id, target, fam) : { ok: false, reason: 'telnet 的 IPv6 位址' };
    if (!r0.ok) {
      print(proto === 'ssh' ? `ssh: Could not resolve hostname ${host}: ${gaiText(r0)}` : `telnet: could not resolve ${target}/telnet: ${gaiText(r0)}`, 'bad');
      print('  ↳ ' + r0.reason, 'hint');
      return;
    }
    const title = `${dev.name}> ${line}`;
    let o = null, ip = '', v6 = false, w = null;
    for (let i = 0; i < r0.addrs.length; i++) {
      const a = r0.addrs[i], last = i === r0.addrs.length - 1;
      v6 = a.v6; ip = addrText(a);
      if (proto === 'ssh' && verbose) print(`debug1: Connecting to ${host} [${ip}] port 22.`, 'dim');
      o = remoteOpen(st(), dev.id, proto, a.ip, user);
      app.showTrace(title, [...(i ? [] : r0.log), ...o.res.log], [...(i ? [] : r0.hops), ...o.res.hops], o.res);
      if (proto === 'telnet') print(`Trying ${ip}...`);
      // SYN 沒有回答：停在這裡等重送（每一次重送都是重新連一次，用同一個來源埠）
      w = await waitConn(o.res, { v6, dst: v6 ? a.ip : undefined, run: (s, extra) => (o = remoteOpen(s, dev.id, proto, a.ip, user, extra)).res, title,
        ...(proto === 'ssh' ? { timeout, by: `ConnectTimeout=${timeout}`, opt: `ssh -o ConnectTimeout=3 ${user}@${target}` } : {}) });
      if (w.aborted) return false;
      // TCP 連上了（之後才被重設、或設備說要密碼也算）就不再換位址
      if (o.ok || o.noPass || (!o.refused && wasReset(o.res))) break;
      const why = o.refused ? 'Connection refused' : (v6 ? connErr6(o.res) : connErr4(o.res)) || 'Connection timed out';
      if (proto === 'ssh' && verbose) print(`debug1: connect to address ${ip} port 22: ${why}`, 'dim');
      if (last) break;
      // telnet 換下一個位址之前把這一個的錯誤印出來；ssh 只有 -v 才看得到
      if (proto === 'telnet') print(`telnet: connect to address ${ip}: ${why}`, 'bad');
      print('  ↳ ' + nextNote(proto, target, { v6, shown: ip, w, reason: o.reason, r0 }), 'hint');
    }
    if (o.ok && proto === 'ssh' && verbose) print('debug1: Connection established.', 'dim');
    if (o.noPass) {
      // TCP 連得上，但設備說「這條線路要密碼，可是沒有設定」就把連線關掉
      print(`Connected to ${ip}.`);
      print('');
      print('Password required, but none set', 'bad');
      print('Connection closed by foreign host.', 'dim');
      print('  ↳ ' + o.reason, 'hint');
      return;
    }
    if (!o.ok && !o.refused && wasReset(o.res)) {
      if (proto === 'ssh') { print('kex_exchange_identification: read: Connection reset by peer', 'bad'); print(`Connection reset by ${ip} port 22`, 'bad'); }
      else { print(`Connected to ${ip}.`, 'ok'); print("Escape character is '^]'.", 'dim'); print('Connection closed by foreign host.', 'bad'); }
      print('  ↳ ' + RESET_NOTE + o.reason, 'hint');
      return;
    }
    if (!o.ok) {
      const why = o.refused ? 'Connection refused' : (v6 ? connErr6(o.res) : connErr4(o.res)) || 'Connection timed out';
      print(proto === 'ssh' ? `ssh: connect to host ${host} port 22: ${why}` : `telnet: Unable to connect to remote host: ${why}`, 'bad');
      unrHint(o.res, v6);
      print('  ↳ ' + (w.note || o.reason), 'hint');
      return;
    }
    const r = (app.remote[dev.id] = { conn: o.conn, kind: o.kind, key: o.key, ip, stage: null, sess: null, auth: o.auth, exec: (auth && auth.exec) || '', tty: !!(auth && auth.tty), pipe: (auth && auth.pipe) || null });
    // 主機金鑰與公開金鑰驗證用的那一份（網路設備的主機金鑰是 RSA）
    // known_hosts 記的是打的名稱（小寫）：用名稱連就記名稱
    r.ks = { conn: o.conn, ip, host, user, key: o.key, ktype: 'RSA', auth: auth || {} };
    if (o.open && r.exec) { execOnce(r); return; } // no login 又帶著指令：直接執行
    if (o.open) {
      // no login：不用驗證就直接進去了
      print(`Connected to ${ip}.`);
      banner(r);
      shell(r);
      print('（這台設備的 line vty 是 no login：任何人連進來都不用帳號密碼）', 'hint');
      return;
    }
    if (proto === 'ssh') {
      // 第一次連到這台主機：先確認它的金鑰指紋。之後同一個 IP 換了一台設備（或有人冒充），用戶端會拒絕連線
      const hk = xfer.keys.hostCheck(r.ks);
      if (hk === 'ask') r.stage = 'key';
      else if (hk === 'ok') sshLogin(r, xfer.keys.auth(r.ks));
      else {
        remoteClose(st(), o.conn);
        endRemote(null, null, hk === 'changed' ? `${host} 現在是另一台設備在回應（金鑰和上次不一樣）。確定是設備換過的話，輸入 ssh-keygen -R ${host} 把舊的紀錄刪掉再連一次。` : null);
      }
    } else {
      print(`Connected to ${ip}.`);
      banner(r);
      print('User Access Verification');
      print('');
      if (o.auth === 'line') { r.stage = 'pass'; } else r.stage = 'user';
    }
  };
  /**
   * ssh 帳號@設備 <指令>：SSH 的 exec（不開互動的命令列）—— 登入之後對方執行這一條，印出結果就結束連線、回到本機。
   * 沒有 MOTD 的 banner、沒有提示字元；指令要回答問題的話沒有人回答，設備直接結束。-t 要了終端機，結束時印 Connection to … closed.
   */
  const execOnce = (r) => {
    const c = r.conn, s = st(), ios = r.kind === 'ios';
    shell(r);
    if (r.ks && r.ks.auth && r.ks.auth.verbose) print(`debug1: Sending command: ${r.exec}`, 'dim');
    const sent = remoteSend(s, c, r.exec);
    if (!sent.ok) { lost(r, sent); return; }
    r.asked = r.exec;
    // 輸出接到本機的管線（沒加引號的 |）或 > 檔名：設備印的東西進管線（錯誤訊息與密碼提示照樣在畫面上）
    const pp = r.pipe && pipeOf(app, dev.id) === r.pipe ? r.pipe : null;
    if (pp) pp.capturing = true;
    let out;
    try { out = ios ? iosRun(app, c.to, r.sess, r.exec, print) : fortiRun(app, c.to, r.sess, r.exec, print); } finally { if (pp) pp.capturing = false; }
    if (out.changed) ctx.commit(false);
    if (out.xfer) app.showTrace(`${s.devices[c.to].name}# ${r.exec}`, out.xfer.log, out.xfer.hops, out.xfer);
    if (out.wait > 0) { remoteBusy(s, c, true); app.tick(Math.ceil(out.wait)); remoteBusy(s, c, false); }
    const asks = !!(r.sess && r.sess.pending), conf = ios ? r.sess.mode !== 'exec' : !!r.sess.depth;
    if (pp) {
      // show running-config（FortiOS 的 show / show full-configuration）存下來的是設定檔：之後可以用 scp 放回設備
      const cfg = ios ? /^sh(o(w)?)?\s+(run(n(i(n(g(-(c(o(n(f(i(g)?)?)?)?)?)?)?)?)?)?)?|start(u(p(-(c(o(n(f(i(g)?)?)?)?)?)?)?)?)?)\s*$/i.test(r.exec) : /^show(\s+full-configuration)?\s*$/i.test(r.exec);
      // 過濾過（| grep …）的就不是完整的設定檔了
      const whole = cfg && pp.buf.length > 0 && !pp.chain.length;
      const n = (pipeFlush(app, dev.id, true, whole ? 'config' : 'other') || { lines: [] }).lines.length;
      if (pp.outName && !app.sshSaveTold) { app.sshSaveTold = true; print(`  ↳ 輸出存進了本機的 ${pp.outName}（${n} 行，畫面上不會出現）：cat ${pp.outName} 看內容${whole ? '；這是設定檔，可以當作備份，之後用 scp 放回設備' : ''}`, 'hint'); }
    }
    remoteClose(st(), c);
    endRemote(r.tty ? `Connection to ${r.ip} closed.` : null, 'dim');
    if (out.reloaded) print('  ↳ 設備重新開機了', 'hint');
    else if (asks) print('  ↳ 這條指令還要回答問題，但 ssh 後面帶著指令時沒有互動的命令列可以回答：設備直接結束了。要回答就先 ssh 進去再打這條指令', 'hint');
    else if (conf) print(`  ↳ 指令執行完連線就結束了：進了設定模式也做不了下一步。要改設定就先 ssh 進去，或用 Ansible / ${ios ? 'RESTCONF' : 'FortiOS 的 REST API'} 這類自動化工具`, 'hint');
    ctx.commit(false);
  };
  /** 登入成功，接下來打的每一行都送到對方的命令列 */
  const shell = (r) => {
    const c = r.conn;
    r.stage = 'shell';
    const line = 'vty' + Math.max(0, ((st().dyn.vty || {})[c.to] || []).findIndex((v) => v.cid === c.cid));
    r.sess = r.kind === 'ios' ? iosSession(() => st().devices[c.to], st, { user: c.user || '(line)', line, ip: c.seen, priv: c.priv ?? 15 }) : fortiSession(() => st().devices[c.to], st);
    consoleFollow(app, c.to, 'vty:' + c.cid, () => {}); // 從現在開始看：以前的紀錄不會倒出來
  };

  const remoteInput = (line) => {
    const r = remote(), s = st(), c = r.conn, ip = r.ip;
    if (r.stage === 'key') {
      const a = xfer.keys.hostAnswer(r.ks, line);
      if (a === 'ok') sshLogin(r, xfer.keys.auth(r.ks));
      else if (a === 'no') { remoteClose(s, c); endRemote(); }
      return;
    }
    if (r.stage === 'phrase') { sshLogin(r, xfer.keys.phrase(r.ks, line)); return; }
    if (r.stage === 'user') { print('Username: ' + line, 'cmd'); c.user = line.trim(); r.stage = 'pass'; return; }
    if (r.stage === 'pass') {
      if (c.proto === 'telnet') print('Password: ', 'cmd'); // 密碼不會顯示在畫面上
      const a = remoteLogin(s, c, line);
      ctx.commit(false);
      if (a.ok) {
        if (c.proto === 'ssh' && r.exec) { if (a.aaa) print(`（AAA：${a.aaa.trail.join(' → ')}；權限等級 ${a.priv}）`, 'dim'); execOnce(r); return; }
        if (c.proto === 'ssh') banner(r);
        if (a.aaa) print(`（AAA：${a.aaa.trail.join(' → ')}；權限等級 ${a.priv}）`, 'dim');
        shell(r);
        print('');
      } else if (a.closed) {
        endRemote(c.proto === 'ssh' ? `${c.user}@${ip}: Permission denied (${sshMethods(s.devices[c.to]).join(',')}).` : r.auth === 'line' ? '% Bad passwords' : '% Login invalid', 'bad', a.reason);
        if (c.proto === 'telnet') print('Connection closed by foreign host.', 'dim');
      } else if (c.proto === 'ssh') { print('Permission denied, please try again.', 'bad'); if (a.aaa) print('  ↳ AAA：' + a.aaa.trail.join(' → '), 'hint'); askPass(r); }
      else if (r.auth === 'line') { print('% Login invalid', 'bad'); print(''); r.stage = 'pass'; }
      else { print('% Login invalid', 'bad'); print(''); r.stage = 'user'; }
      return;
    }
    // 已經登入：這一行送到對方的命令列
    const ios = r.kind === 'ios';
    if (!(r.sess.pending && r.sess.pending.secret)) print(r.sess.prompt() + (ios ? ' ' : '') + line, 'cmd');
    const low = line.trim().toLowerCase();
    const atTop = ios ? r.sess.mode === 'exec' && !r.sess.pending : !r.sess.depth;
    if (atTop && ['exit', 'logout', 'quit'].includes(low)) {
      remoteClose(s, c);
      // 先把這段登入收掉再重畫：不然畫面更新的時候會以為是對方把連線切斷的
      endRemote(c.proto === 'ssh' ? `Connection to ${ip} closed.` : 'Connection closed by foreign host.', 'dim');
      ctx.commit(false);
      return;
    }
    const sent = remoteSend(s, c, line);
    if (!sent.ok) { lost(r, sent); return; }
    // terminal monitor：用 SSH / Telnet 登入時，紀錄與 debug 的訊息預設只會出現在 console 上，要自己打開才看得到
    if (ios && /^term(i(n(a(l)?)?)?)?\s+mon/i.test(low)) r.monitor = true;
    if (ios && /^term(i(n(a(l)?)?)?)?\s+no\s+mon/i.test(low)) r.monitor = false;
    // 回答設備的問題（檔名、密碼）時，封包追蹤的標題用開始問答的那一條指令：回答可能是密碼
    const answer = !!(r.sess && r.sess.pending);
    if (!answer) r.asked = line;
    const out = ios ? iosRun(app, c.to, r.sess, line, print) : fortiRun(app, c.to, r.sess, line, print);
    if (out.clear) logs.length = 0;
    if (out.changed) ctx.commit(false);
    if (out.xfer) app.showTrace(`${st().devices[c.to].name}# ${answer ? r.asked : line}`, out.xfer.log, out.xfer.hops, out.xfer);
    if (out.wait > 0) {
      // 指令執行期間（例如 copy 傳一個大檔案）時間照樣在走，但這條連線不算閒置
      remoteBusy(s, c, true);
      app.tick(Math.ceil(out.wait));
      remoteBusy(s, c, false);
    }
    if (!ios || r.monitor) consoleFollow(app, c.to, 'vty:' + c.cid, print); else consoleFollow(app, c.to, 'vty:' + c.cid, () => {});
    if (out.reloaded) endRemote(`Connection to ${ip} closed by remote host.`, 'warn', '設備重新開機了，所有登入的連線都會中斷。');
  };

  /** 連線斷了：說明是設備那一端主動結束，還是路上有設備把這條連線忘了 */
  const lost = (r, why) => {
    const d = st().devices[r.conn.to], c = r.conn;
    if (why.by === 'net') {
      remoteClose(st(), c);
      endRemote(c.proto === 'ssh' ? `packet_write_wait: Connection to ${r.ip} port 22: Broken pipe` : 'Connection closed by foreign host.', 'bad', '這一行沒有送到對方：' + why.reason);
    } else {
      const lim = why.limit;
      endRemote(c.proto === 'ssh' ? `Connection to ${r.ip} closed by remote host.` : 'Connection closed by foreign host.', 'warn',
        d && lim > 0 ? `${d.name} 把這條登入連線結束了：閒置超過 ${fmtDur(lim)} 就會自動登出（${r.kind === 'ios' ? 'line vty 的 exec-timeout' : 'config system global 的 admintimeout'}），或是設備重新開機${r.kind === 'ios' ? '、有人在那台打 clear line 把這條登入清掉' : ''}了。` : '設備那一端已經把這條登入連線結束了。');
    }
  };

  // 檔案傳輸（scp / sftp / tftp / ftp）與家目錄裡的檔案：ui/term-xfer.js、ui/term-ftp.js
  const xfer = xferTools({ app, dev: () => dev, st, print, commit: () => ctx.commit(false), resolve, waitConn, sleep: sleepSim, amend, cols, unrHint, USER, HOST, RESET_NOTE, piped, exit: (n) => setCode(n) });

  /** bash 的變數：$HOME、$USER、$HOSTNAME、$PWD、$SHELL（$? 這類沒有做） */
  /** 這台電腦的 bash 變數（ui/term-env.js）：登入就有的環境變數、HOSTNAME，與 X=1、export 設的 */
  // bash 自己的 $HOSTNAME 是登入時 gethostname() 拿到的：改了主機名稱、重新開機再登入之後才是新的（自己指定過的就不動）
  const bashOf = () => {
    const sh = shellOf(app, dev, { user: USER, host: HOST, ...rdmaShell(dev) }), now = PHOST();
    if (sh.loginHost === undefined) sh.loginHost = sh.vars.HOSTNAME;
    if (sh.loginHost !== now) { if (sh.vars.HOSTNAME === sh.loginHost) sh.vars.HOSTNAME = now; sh.loginHost = now; }
    return sh;
  };
  const pwd = () => { const rel = xfer.cwd(); return `/home/${USER}${rel ? '/' + rel : ''}`; };
  /** 指令替換的結果（這一行用到的）：$( … ) 換成 ${__csN}，展開的規則跟變數一樣（引號外面照空白切開、引號裡原樣） */
  const csVars = {};
  let csSeq = 0, csLast = null;
  /** $RANDOM：每次取值都是新的 0 到 32767（bash 的 15 位元亂數） */
  const rand15 = () => String(Math.floor(Math.random() * 32768));
  // $$ 是登入的 bash 的 pid、PPID 是 login 的（agetty exec 成 login，pid 不變）：和 ps、lsof 看到的一樣
  const shPids = () => { const b = loginOf(st(), dev).bash, lg = hostProcs(dev, { user: USER, sync: !(dev.clock && dev.clock.sync === false), docker: !!dev.docker }).list.find((p) => p.key === 'login'); return { $: b, PPID: lg ? lg.pid : 1 }; };
  const shVars = () => ({ ...shPids(), ...bashOf().vars, ...csVars, PWD: pwd(), '?': (app.lastStatus || {})[dev.id] || 0, RANDOM: rand15() });
  /** type / which / command / hash 看到的這台電腦（ui/term-type.js）：別名、PATH、hash 表、裝了哪些程式；over 是指令前面的 X=1 */
  const typeCtx = (over) => ({
    alias: bashOf().alias || {}, vars: { ...shVars(), ...(over || {}) }, sh: bashOf(), cwd: pwd(), home: `/home/${USER}`,
    feat: { docker: !!dev.docker, git: !!dev.git, tf: !!dev.tf, ansible: !!dev.ansible, py: !!dev.py, gpu: isGpuSrv(dev), rdma: rdmaNics(dev).length > 0, fc: hasFc(dev), api: (dev.apps || []).includes('api') || !!dev.ansible,
      rpc: rpcInstalled(dev) },
    exec: (p) => !!dev.git && p === `/home/${USER}/backup.sh`,
  });
  /**
   * bash 執行一個程式之前先找到它（findcmd.c 的 search_for_command）：hash 表裡有的直接用、沒有的照 PATH 找再記進表裡（管線、$( ) 裡的是子程序記的，這個 shell 的表不變）。
   * 找不到（PATH 被改掉了）：Ubuntu 的 command_not_found_handle 交給 command-not-found，說程式在哪個目錄、PATH 少了什麼，結束狀態 127。回傳 false 表示不執行
   */
  const findProg = (name, o = {}) => {
    if (!name || name.includes('/') || BASH_BUILTINS.has(name) || BASH_KEYWORDS.has(name)) return true;
    const tc = typeCtx();
    if (!isDiskCmd(name, tc)) return true;
    const temp = o.env && 'PATH' in o.env ? o.env.PATH : undefined;
    const r = searchForCommand(tc, name, { noHash: o.noHash, tempPath: temp, stdpath: o.std });
    if (r.path && !isExec(r.path, tc)) { print(`-bash: ${r.path}: No such file or directory`, 'bad stderr'); setCode(127); return false; }
    if (!r.miss) return true;
    const sh = bashOf(), envPath = temp !== undefined ? temp : sh.exp.has('PATH') ? sh.vars.PATH ?? '' : '', now = temp !== undefined ? temp : sh.vars.PATH;
    if (r.noPath) print(`-bash: ${name}: No such file or directory`, 'bad stderr');
    else for (const l of notFoundAdvice(name, tc, envPath)) print(l, 'warn');
    if (!app.pathTold) { app.pathTold = true; print(`  ↳ PATH ${now ? `現在是「${now}」：bash 只在這些目錄裡找程式` : now == null ? '沒有設定：bash 只在目前的目錄找' : '是空的：bash 只在目前的目錄找'}。Ubuntu 預設的是 ${UBUNTU_PATH}`, 'hint'); }
    setCode(127);
    return false;
  };
  /** command -p：這一次照 /bin:/usr/bin 找、不記進 hash 表 */
  let stdOnce = false;
  /** 算術（ui/term-arith.js）的變數：讀 shell 的變數、寫回去（十進位的字串）；varTick 記變數真的變了幾次（迴圈的空轉檢查） */
  let varTick = 0;
  const arithEnv = (name) => ({
    name,
    get: (n) => { const v = bashOf().vars; return n === 'RANDOM' ? rand15() : Object.hasOwn(v, n) ? v[n] : Object.hasOwn(csVars, n) ? csVars[n] : n === 'PWD' ? pwd() : undefined; },
    set: (n, x) => { const v = bashOf().vars; if (v[n] !== x) varTick++; v[n] = x; },
    noArray: () => { if (!app.arrayTold) { app.arrayTold = true; print('  ↳ 這個模擬的 bash 沒有陣列：a[0] 就是 a，其他的元素（a[1]=5）設定了也不會留著', 'hint'); } },
  });
  /** 管線裡的程式讀檔案：家目錄裡的，還有 /etc 底下這幾個系統檔（/etc/shadow、/etc/gshadow 是 root:shadow 640：一般使用者 Permission denied） */
  const readFile = (name) => (/^\/etc\/g?shadow$/.test(name) ? (asRoot ? { lines: [] } : { err: 'Permission denied' })
    : ROOT_FILE.test(name) ? (asRoot ? { lines: sysLines(name).map((l) => l.t) } : { err: 'Permission denied' })
    : SYS_FILE.test(name) ? { lines: sysLines(name).filter((l) => l.c !== 'hint').map((l) => l.t) } : xfer.readText(name));
  let asRoot = false; // 這個指令是不是 sudo（讀 /etc/shadow 用的）
  let iptStdin = null; // sudo iptables-restore < 檔案：bash 打開的那個檔案的內容（iptCmd 拿走）
  /**
   * 核心的主機名稱：開機時 systemd 照 /etc/hostname 設（沒有這個檔是 localhost）；sudo hostname 新名稱、hostnamectl 改的是這個，
   * 記著是哪一次開機改的，重新開機（或重新整理頁面）就回到 /etc/hostname 的
   */
  const kernKey = () => `${app.level ? app.level.id : ''}|${dev.id}`;
  const KHOST = () => { const k = (app.kernHost ||= {})[kernKey()]; return k && k.boot === bootT() ? k.name : ETCHOST() || 'localhost'; };
  const setKHost = (name) => { (app.kernHost ||= {})[kernKey()] = { name, boot: bootT(), at: st().clock || 0 }; };
  // environ：程式看得到的環境變數（export 的，加上這個指令前面的 X=1）
  const pipeEnv = (over) => ({ readFile, writeFile: (n, l, a) => xfer.writeText(n, l, a), environ: envOf(bashOf(), pwd(), over) });
  /** cat、grep 讀得到的系統檔 */
  const SYS_RE = /^\/etc\/(resolv\.conf|os-release|lsb-release|hostname|hosts|passwd|group|machine-id|machine-info|nftables\.conf)$|^\/proc\/(uptime|loadavg|meminfo|swaps|sys\/kernel\/(pid_max|hostname|random\/boot_id))$|^\/sys\/class\/dmi\/id\/(sys_vendor|product_name|product_version|product_family|bios_vendor|bios_version|bios_date|chassis_type|chassis_vendor|board_vendor|board_name)$/;
  /** 只有 root 讀得到的（/sys/class/dmi/id 的序號與 UUID 是 0400） */
  const ROOT_RE = /^\/sys\/class\/dmi\/id\/(product_serial|product_uuid|board_serial|chassis_serial)$/;
  // ufw 的檔案（/etc/ufw、/etc/default/ufw、/usr/share/ufw）：*.rules 與 *.init 是 0640（root:root），其他的 0644
  const ufwF = (p) => (isUfwPath(p) ? ufwFile(dev, p) : null);
  const ROOT_FILE = { test: (p) => ROOT_RE.test(p) || (!!ufwF(p) && !(ufwF(p).mode & 0o004)) };
  // /etc/hostname 被 hostnamectl 刪掉、/etc/machine-info 還沒有建（沒有設過 pretty 名稱、chassis 這些）的時候就是沒有這個檔
  const SYS_FILE = { test: (p) => (SYS_RE.test(p) && !(p === '/etc/hostname' && !ETCHOST()) && !(p === '/etc/machine-info' && !machineInfoLines().length)) || (!!ufwF(p) && !!(ufwF(p).mode & 0o004)) };
  const KEYBOARD = (w) => (w[0] === 'tr' ? `  ↳ tr 只讀「標準輸入」（不能給檔名）—— 真的終端機上會停在那裡等你從鍵盤打字（Ctrl+D 結束）。這個模擬不支援從鍵盤輸入：接在管線後面（echo hello | ${w.join(' ')}），或用 < 檔名`
    : `  ↳ ${w[0]} 沒有給檔名：它讀的是「標準輸入」—— 真的終端機上會停在那裡等你從鍵盤打字（Ctrl+D 結束）。這個模擬不支援從鍵盤輸入：給它檔名，或接在管線後面，例如 ip addr | ${w.join(' ')}`);

  /** 單獨用的過濾器（grep x 檔名、wc -l 檔名、sort 檔名） */
  function filterAlone(line, over) {
    const w = shellWords(line, shVars());
    if (w[0] === 'sudo') w.shift();
    const f = pipeFilter(w, { ...pipeEnv(over), tty: !piped() }); // 輸出直接上畫面（grep --color=auto 會上色）
    for (const e of f.err) print(e, 'bad');
    if (!f.ok) { setCode(/grep$/.test(f.name || w[0]) ? 2 : 1); return; } // 選項不對：grep 是 2，coreutils 是 1
    if (!f.files.length && !f.noInput) { print(KEYBOARD(w), 'hint'); return; }
    const r = f.run([], true);
    for (const e of r.err) print(e, 'bad');
    for (const l of r.lines) print(l.t, l.c);
    setCode(r.status || 0); // grep 沒找到是 1、檔案打不開是 2
  }

  /**
   * 一行指令串（a; b、a && b、a || b）：bash 先看整行有沒有語法錯誤（有的話一個都不做），再照順序一個一個做 ——
   * && 前一個成功（結束狀態 0）才做、|| 前一個失敗才做、; 不管。被 Ctrl+C 殺掉的（130）後面都不做了。回傳 false：最後一個失敗了
   */
  /** 正在跑的迴圈（for / while / until）：Ctrl+C 停掉它；提示字元等它結束才出來 */
  const loopOn = () => !!(app.loopRun || {})[dev.id];
  const loopIntr = (seq) => (app.loopIntr || {})[dev.id] === seq;
  const setLast = (code) => { (app.lastStatus ||= {})[dev.id] = code; };
  /**
   * bash 讀完一整行才執行：語法先整行檢查（複合指令裡面的也是）。回傳 { bad（bash 抱怨的 token）, open（還沒打完：list 是 && / || 結尾）, badName, trail } 或 {}
   */
  const listCheck = (text) => {
    const L = splitTop(text), parts = L ? L.parts : [{ text: text.trim(), op: '' }];
    if (L && L.bad) return { bad: L.bad };
    for (let k = 0; k < parts.length; k++) {
      const t = parts[k].text.replace(/^!\s+/, '');
      const stray = strayWord(t);
      if (stray) return { bad: stray };
      const ac = arithCmdOf(t);
      if (ac) {
        // (( 式子 ))：後面只能接 ; && || 這些（重新導向、| 這個模擬沒有做）
        if (ac.open) return { open: true, arith: true };
        if (ac.rest) return ac.next && ac.next.w != null && !/^\d*[<>]/.test(ac.next.w) ? { bad: ac.next.w } : { trail: ac.rest, arith: true };
        continue;
      }
      if (isCompound(t)) {
        const p = parseLoop(t);
        if (p.bad || p.open || p.badName || p.trail || p.perr) return p;
        const subs = p.kind === 'if' ? [...p.arms.flatMap((a) => [a.cond, a.body]), p.els] : [p.cond, p.body];
        for (const sub of subs) if (sub != null) { const r = listCheck(sub); if (r.bad || r.open || r.badName || r.trail || r.perr) return r; }
        continue;
      }
      if (isEcnSysfs(t)) continue;
      const pl = splitPipeline(t);
      if (pl && pl.bad) return { bad: pl.bad };
      if (pl && pl.open && k < parts.length - 1) return { bad: parts[k + 1].op }; // a | ; b
    }
    if (L && L.open) return { open: true, list: true };
    if (/\$\(|`/.test(text) && substSpans(text).some((x) => x.open)) return { open: true, sub: true };
    return {};
  };
  /**
   * 一整行：先做大括號展開（{1..3}、10.0.0.{1,2}：bash 第一個做的展開，引號裡的不算）、檢查語法，再一個一個照順序做
   * （a; b、a && b、a || b，看前一個的結束狀態決定要不要做下一個）
   */
  async function runList(line) {
    const text = braceLine(line), chk = listCheck(text);
    if (chk.bad) { print(`bash: syntax error near unexpected token \`${chk.bad}'`, 'bad'); setLast(2); return false; }
    if (chk.badName) { print(`bash: \`${chk.badName}': not a valid identifier`, 'bad'); setLast(1); return false; }
    // for (( )) 不是剛好三段（make_arith_for_command 的 parser_error）
    if (chk.perr) { chk.perr.forEach((l) => print(`bash: ${l}`, 'bad')); setLast(2); return false; }
    if (chk.open) {
      print('>', 'dim');
      print(chk.arith ? '  ↳ (( 還沒打完（少了 ))）：真的 bash 會出現「>」等你打下一行。這個模擬要一次打完整行（例如 (( i++ ))、(( x > 3 )) && echo big）' : chk.sub ? '  ↳ 少了 ) 或 `：真的 bash 會出現「>」等你把指令替換打完。這個模擬要一次打完整行（例如 echo "$(hostname)"）' : chk.list ? '  ↳ 最後是 && 或 ||：真的 bash 會出現「>」等你把下一個指令打完。這個模擬要一次打完整行（例如 ping -c 1 10.0.0.1 && echo ok）'
        : '  ↳ 還沒打完（少了 do / done、then / fi）：真的 bash 會出現「>」等你打下一行。這個模擬要一行打完，中間用 ; 隔開（for i in 1 2 3; do echo $i; done、if ping -c 1 10.0.0.1; then echo up; fi）', 'hint');
      return undefined;
    }
    if (chk.trail) {
      print(chk.arith ? `  ↳ (( )) 後面接「${chk.trail}」這個模擬沒有做：(( )) 用來算數字、看結束狀態（(( x > 3 )) && echo big）` : `  ↳ done / fi 後面接「${chk.trail}」（整個迴圈的輸出進管線或檔案）這個模擬沒有做：把 | 或 > 放進迴圈裡面（for i in 1 2; do ping -c 1 10.0.0.$i | grep ttl; done）`, 'hint');
      setLast(1);
      return false;
    }
    const seqs = (app.listSeq ||= {}), seq = (seqs[dev.id] = (seqs[dev.id] || 0) + 1);
    const r = await runSeq(text, seq, 0, false);
    return r.stop || r.code ? false : undefined;
  }
  /**
   * 一串指令（整行，或迴圈、if 裡面的那一段）：回傳 { code, stop（'abort' 另外打了指令、'intr' Ctrl+C、'fatal' 整行放棄）, brk / cont（還要跳出幾層） }。
   * loops：外面有幾層迴圈（break 有沒有意義）；nested：在複合指令裡面（每一個指令都要等它結束，下一圈才開始）
   */
  async function runSeq(text, seq, loops, nested, collect) {
    const L = splitTop(text), parts = L ? L.parts : [{ text: text.trim(), op: '' }];
    let status = null;
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k], more = nested || k < parts.length - 1;
      if (status != null && ((p.op === '&&' && status !== 0) || (p.op === '||' && status === 0))) continue;
      if (loopIntr(seq)) return { code: 130, stop: 'intr' };
      // ! 指令：結束狀態反過來（0 變 1，其他變 0）
      const neg = /^!(\s+|$)/.exec(p.text), t = neg ? p.text.slice(neg[0].length) : p.text;
      let res;
      if (neg && !t) res = { code: 0 };
      else if (arithCmdOf(t)) {
        // (( 式子 ))（execute_arith_command）：算錯了只是這個指令失敗（結束狀態 1），後面的照做；值是 0 也是 1
        const r = await arithRun(arithCmdOf(t).expr, seq, '((');
        if (r.stop) { if (r.stop === 'intr') setLast(r.code); return { code: r.code ?? 1, stop: r.stop }; }
        res = { code: r.ok && r.value !== 0n ? 0 : 1 };
        setLast(res.code);
      } else if (isCompound(t)) {
        const c = parseLoop(t);
        res = c.kind === 'if' ? await runIf(c, seq, loops, collect) : await runLoop(c, seq, loops + 1, collect);
        if (res.stop) { if (res.stop === 'intr') setLast(res.code); return res; }
        setLast(res.code);
        if (res.brk || res.cont) return res;
      } else {
        const lc = loopCtl(t);
        if (lc) {
          // break / continue（bash 的 break.def）：外面沒有迴圈的話只說一聲，結束狀態 0
          if (!loops) { print(`bash: ${lc.kind}: only meaningful in a \`for', \`while', or \`until' loop`, 'bad'); setLast(0); status = 0; continue; }
          if (lc.fatal) { print(lc.err, 'bad'); const ls = (app.lastStatus ||= {}); ls[dev.id] = (ls[dev.id] || 0) | 128; return { code: ls[dev.id], stop: 'fatal' }; }
          if (lc.err) print(lc.err, 'bad');
          setLast(lc.code);
          return { code: lc.code, [lc.kind === 'break' ? 'brk' : 'cont']: lc.n };
        }
        res = await runOne(t, more, seq, collect);
        if (res.abort) return { code: 1, stop: 'abort' };
        if (res.fatal) return { code: res.code, stop: 'fatal' };
        if (res.intr) return { code: res.code, stop: 'intr' };
        if (res.sig && loops && !app.loopSigTold) {
          app.loopSigTold = true;
          print('  ↳ ping 自己接住了 Ctrl+C（印完統計、正常結束），bash 看它不是被訊號結束的，所以迴圈照樣做下一圈（真的 bash 也是這樣）。要停掉整個迴圈：在 sleep 這類直接被 Ctrl+C 結束的指令跑的時候按', 'hint');
        }
      }
      status = neg ? (res.code ? 0 : 1) : res.code;
      if (neg) setLast(status);
    }
    return { code: status ?? 0 };
  }
  /** if：照順序試每一個條件，第一個成功（0）的做它的 then；都不成功做 else。結束狀態是做的那一段的，什麼都沒做是 0 */
  async function runIf(c, seq, loops, collect) {
    for (const a of c.arms) {
      const r = await runSeq(a.cond, seq, loops, true, collect);
      if (r.stop || r.brk || r.cont) return r;
      if (r.code === 0) return runSeq(a.body, seq, loops, true, collect);
    }
    return c.els != null ? runSeq(c.els, seq, loops, true, collect) : { code: 0 };
  }
  /** 模擬時間沒有前進的話，while / until 最多轉這麼多圈（真的 bash 會一直轉到 Ctrl+C） */
  const SPIN_MAX = 1000;
  /** 變數一直在變、模擬時間卻沒有前進（while true; do ((i++)); done）：最多轉這麼久（毫秒，真的時間；純算術一圈大約 0.1 ms） */
  const IDLE_MS = 3000;
  /**
   * for / while / until：for 的字照 bash 展開（$X 照空白切開）、每一圈設定變數（shell 的變數，迴圈結束後留著最後一個值）；
   * break N / continue N 往外傳；結束狀態是最後一次做的指令的，一圈都沒做是 0
   */
  async function runLoop(c, seq, loops, collect) {
    const runs = (app.loopRun ||= {}), own = !runs[dev.id];
    if (own) { runs[dev.id] = seq; loopHints = new Set(); }
    let status = 0, spins = 0, n = 0, clock = st().clock || 0, vt = varTick, idle = 0, idleT = performance.now();
    // 每一圈結束：畫面有機會更新、Ctrl+C 有機會進來；另外打了指令就不做了
    const step = async () => {
      n++;
      // 變數變了（(( i++ ))、x=$((x+1))）也算有進展；只是變數在變的話最多轉 IDLE_MS
      if ((st().clock || 0) !== clock) { clock = st().clock || 0; spins = 0; idle = 0; idleT = performance.now(); } else { idle++; if (varTick !== vt) { vt = varTick; spins = 0; } else spins++; }
      // 讓出去一下（MessageChannel：背景的分頁也不會被拖慢成一秒一次）
      if (n % 20 === 0) { draw(); await new Promise((ok) => { const ch = new MessageChannel(); ch.port1.onmessage = () => { ch.port1.close(); ok(); }; ch.port2.postMessage(0); }); }
      if (app.listSeq[dev.id] !== seq) return { code: 1, stop: 'abort' };
      if (loopIntr(seq)) return { code: 130, stop: 'intr' };
      if ((c.kind !== 'for' || c.arith) && (spins >= SPIN_MAX || performance.now() - idleT >= IDLE_MS)) {
        print('^C');
        print(spins >= SPIN_MAX ? `  ↳ 這個迴圈轉了 ${SPIN_MAX} 圈，模擬時間都沒有前進（裡面沒有 sleep 或 ping 這種要等的指令）：真的 bash 會一直轉到你按 Ctrl+C，這裡先幫你停下來。監看的迴圈通常是 while true; do …; sleep 1; done`
          : `  ↳ 這個迴圈轉了 ${idle} 圈（${IDLE_MS / 1000} 秒），變數一直在變、模擬時間卻都沒有前進：這個模擬最多轉這麼久就先停下來（真的 bash 會轉到條件不成立，或一直轉到你按 Ctrl+C）`, 'hint');
        return { code: 130, stop: 'intr' };
      }
      return null;
    };
    // 這一圈的結果：'next'（下一圈）、'stop'（跳出這個迴圈）或要往外傳的結果
    const after = (r) => {
      if (r.stop) return r;
      status = r.code;
      if (r.brk) return r.brk > 1 ? { code: status, brk: r.brk - 1 } : 'stop';
      if (r.cont > 1) return { code: status, cont: r.cont - 1 };
      return 'next';
    };
    try {
      if (c.arith) {
        // for (( 初始; 條件; 每一圈 ))（execute_arith_for_command）：初始算錯是 1、不做；條件、每一圈算錯也是 1；continue 照樣做「每一圈」
        const ev = (e) => arithRun(e, seq, '((');
        let r = await ev(c.arith.init);
        if (r.stop) return { code: r.code ?? 1, stop: r.stop };
        if (!r.ok) return { code: 1 };
        for (;;) {
          r = await ev(c.arith.test);
          if (r.stop) return { code: r.code ?? 1, stop: r.stop };
          if (!r.ok) { status = 1; break; }
          if (r.value === 0n) break;
          const a = after(await runSeq(c.body, seq, loops, true, collect));
          if (a === 'stop') break;
          if (a !== 'next') return a;
          r = await ev(c.arith.step);
          if (r.stop) return { code: r.code ?? 1, stop: r.stop };
          if (!r.ok) { status = 1; break; }
          const s = await step();
          if (s) return s;
        }
      } else if (c.kind === 'for') {
        let words = [];
        if (c.words != null) {
          const sub = await substAll(c.words.join(' '), seq);
          if (sub.stop) return { code: sub.code ?? 1, stop: sub.stop };
          words = shellWords(sub.text, shVars());
          for (const k of sub.vars) delete csVars[k];
        }
        const vars = bashOf().vars;
        for (const w of words) {
          vars[c.name] = w;
          const a = after(await runSeq(c.body, seq, loops, true, collect));
          if (a === 'stop') break;
          if (a !== 'next') return a;
          const s = await step();
          if (s) return s;
        }
      } else {
        for (;;) {
          const t = await runSeq(c.cond, seq, loops, true, collect);
          if (t.stop) return t;
          if (t.brk) { if (t.brk > 1) return { code: t.code, brk: t.brk - 1 }; status = t.code; break; }
          if (!t.cont && (t.code === 0) !== (c.kind === 'while')) break;
          if (!t.cont) {
            const a = after(await runSeq(c.body, seq, loops, true, collect));
            if (a === 'stop') break;
            if (a !== 'next') return a;
          }
          const s = await step();
          if (s) return s;
        }
      }
    } finally {
      if (own) { delete runs[dev.id]; loopHints = null; if (app.loopIntr) delete app.loopIntr[dev.id]; }
    }
    return { code: status };
  }
  /** curl 的 -s（--silent）有、-S（--show-error）沒有：錯誤訊息也不印。短選項可以黏在一起（-fsSL），帶值的選項（-o 檔名）後面那個字不是選項 */
  const curlSilent = (w) => {
    let s = false, S = false;
    const VAL = 'oudHXmwTAerxbcFKEyYzCPQ';
    for (let k = 1; k < w.length; k++) {
      const a = w[k];
      if (a === '--silent') s = true;
      else if (a === '--show-error') S = true;
      else if (/^-[^-]/.test(a)) {
        for (let i = 1; i < a.length; i++) {
          const ch = a[i];
          if (ch === 's') s = true;
          else if (ch === 'S') S = true;
          else if (VAL.includes(ch)) { if (i === a.length - 1) k++; break; }
        }
      }
    }
    return s && !S;
  };
  /**
   * 指令串裡的一個指令（可能是一條管線）：回傳 { code, intr, abort }。後面還有指令的話，ping、scp / sftp 的互動、ssh 的登入都要等它結束
   * （另外打了指令就不等了：abort）。最後一個還在跑的（ping）：結束狀態等它結束的時候才記（ui/jobs.js）
   */
  async function runOne(text0, more, seq, collect) {
    const sub = await substAll(text0, seq);
    if (sub.stop) return sub.stop === 'abort' ? { abort: true } : sub.stop === 'fatal' ? { fatal: true, code: sub.code } : { code: sub.code, intr: true };
    const text = sub.text;
    try {
      return await runOne1(text, more, seq, collect, sub.code);
    } finally { for (const k of sub.vars) delete csVars[k]; }
  }
  /**
   * $( … ) 與 `…`：從左到右執行裡面的指令（它的 stderr 照樣印在畫面上），輸出去掉最後的換行，放進暫時的變數。
   * 回傳 { text（換成 ${__csN} 的這一行）, vars（用到的暫時變數）, code（最後一個指令替換的結束狀態，沒有是 null）, stop }
   */
  async function substAll(text, seq) {
    const spans = /\$\(|`/.test(text) ? substSpans(text) : [];
    if (!spans.length) return { text, vars: [], code: null };
    let out = '', at = 0, code = null;
    const vars = [];
    // 有算術展開的話，$X 也照從左到右的順序取值（換成暫時的變數，引號、切字的規則不變）
    const items = spans.some((s) => s.arith) ? [...spans, ...varRefs(text, spans).map((r) => ({ ...r, ref: true }))].sort((a, b) => a.at - b.at) : spans;
    for (const s of items) {
      out += text.slice(at, s.at);
      at = s.end;
      if (s.ref) {
        const name = `__cs${++csSeq}`, v = shVars()[s.name];
        csVars[name] = v == null ? '' : String(v);
        vars.push(name);
        out += '${' + name + '}';
        continue;
      }
      if (s.arith && isArithSub(s.inner)) {
        // $(( 式子 ))：算錯了是展開的錯誤 —— bash 放棄整行（exp_jump_to_top_level(DISCARD)），$? 是 1
        const r = await arithRun(s.inner.slice(1, -1), seq, '');
        if (r.stop || !r.ok) {
          for (const k of vars) delete csVars[k];
          if (r.stop) return { stop: r.stop, code: r.code };
          setLast(1);
          return { stop: 'fatal', code: 1 };
        }
        out += String(r.value);
        continue;
      }
      const r = await capture(s.inner, seq);
      if (r.stop) { for (const k of vars) delete csVars[k]; return { stop: r.stop, code: r.code }; }
      const name = `__cs${++csSeq}`;
      csVars[name] = r.out;
      vars.push(name);
      code = r.code;
      out += '${' + name + '}';
    }
    return { text: out + text.slice(at), vars, code };
  }
  /**
   * 算一個式子（$(( ))、(( ))、for (( ))）：裡面的 $( ) 先執行、$X 照雙引號裡的規則展開，再照 bash 的 expr.c 算（ui/term-arith.js）。
   * 回傳 { ok: true, value } / { ok: false }（錯誤已經印了）/ { stop }（指令替換被打斷）
   */
  async function arithRun(expr, seq, name) {
    const sub = await substAll(expr, seq);
    if (sub.stop) return { stop: sub.stop, code: sub.code };
    const text = arithExpand(sub.text, shVars());
    for (const k of sub.vars) delete csVars[k];
    const r = arithEval(text, arithEnv(name));
    if (!r.ok) print(r.err, 'bad');
    return r;
  }
  /** 指令替換裡面的那個指令：一個指令或一條管線（大括號照樣展開）；輸出收進 got */
  async function capture(inner, seq) {
    const t = braceLine(inner).trim();
    if (!t) return { out: '', code: 0 };
    const chk = listCheck(t);
    if (chk.bad) { print(`bash: command substitution: line 1: syntax error near unexpected token \`${chk.bad}'`, 'bad'); return { out: '', code: 2 }; }
    if (chk.badName) { print(`bash: \`${chk.badName}': not a valid identifier`, 'bad'); return { out: '', code: 1 }; }
    if (chk.perr) { chk.perr.forEach((l) => print(`bash: command substitution: line 1: ${l}`, 'bad')); return { out: '', code: 2 }; }
    if (chk.open || chk.trail) return { out: '', code: 2 };
    // 子 shell：裡面設定的變數、export 不會帶出來
    const sh = bashOf(), keep = { vars: { ...sh.vars }, exp: new Set(sh.exp) }, got = [];
    let r;
    try { r = await runSeq(t, seq, 0, true, got); } finally {
      for (const k of Object.keys(sh.vars)) if (!(k in keep.vars)) delete sh.vars[k];
      Object.assign(sh.vars, keep.vars);
      sh.exp.clear(); for (const k of keep.exp) sh.exp.add(k);
    }
    if (r.stop === 'abort') return { stop: 'abort' };
    if (r.stop === 'intr') return { stop: 'intr', code: r.code };
    return { out: got.join('\n').replace(/\n+$/, ''), code: r.code };
  }
  async function runOne1(text, more, seq, collect, csCode) {
    const ex = (app.jobExit ||= {});
    delete ex[dev.id];
    const w = shellWords(splitAssign(text).rest || text), prog = String((w[0] === 'sudo' ? w[1] : w[0]) || '').replace(/^.*\//, '');
    const t = (tap = { prog, code: null, quiet: prog === 'curl' && curlSilent(w) });
    let r;
    const savedTap = collect ? tap : null, savedCs = csLast;
    csLast = csCode;
    try {
      if (collect) r = await runPipe(splitPipeline(text) || { segs: [{ text: text.trim(), out: null, err: null, in: null }], bad: '', open: false }, collect);
      else r = await run(text, true);
    } finally { if (tap === t) tap = savedTap; csLast = savedCs; }
    while (more && (jobOf(app, dev.id) || interactive()) && app.listSeq[dev.id] === seq) await new Promise((ok) => setTimeout(ok, 80));
    if (app.listSeq[dev.id] !== seq) return { abort: true };
    const j = ex[dev.id], res = j ? { ...j } : { code: t.code != null ? t.code : r === false ? 1 : 0 };
    if (!jobOf(app, dev.id)) (app.lastStatus ||= {})[dev.id] = res.code;
    return res;
  }

  /**
   * 管線與重新導向（ui/term-pipe.js）：bash 先把每一段的 < / > / >> / 2> 檔案打開（> 清成空的；打不開整條都不執行），
   * 管線後面的程式同時啟動（沒有這個程式、選項不對的錯誤馬上印），左邊那個程式印的東西進管線。回傳 false：管線最後一個程式失敗了（a | grep x && b 的 b 不做）
   */
  async function runPipe(pl, collect) {
    if (pl.bad) { print(`bash: syntax error near unexpected token \`${pl.bad}'`, 'bad'); return false; }
    if (pl.open) { print('>', 'dim'); print('  ↳ 最後是 |：真的 bash 會出現「>」等你把管線的下一段打完。這個模擬要一次打完整條（例如 ip addr | grep inet）', 'hint'); return false; }
    const vars = shVars(), env = pipeEnv(), segs = pl.segs, n = segs.length, first = segs[0], ttyOut = !collect && !piped();
    // 後面那幾段前面的 X=1（… | GREP_COLORS='mt=01;32' grep x、… | LC_ALL=C sort）：只放進那一個程式的環境
    const segAssign = (text) => {
      const a = splitAssign(text);
      if (!a.assigns.length || a.viaEnv || !a.rest) return { text, over: {} };
      let vv = vars;
      const over = {};
      for (const x of a.assigns) { const v = assignValue(x.raw, vv), nv = x.append ? (vv[x.name] ?? '') + v : v; over[x.name] = nv; vv = { ...vv, [x.name]: nv }; }
      return { text: a.rest, over };
    };
    const file = (to) => !!to && typeof to === 'object';
    const open = (to) => {
      if (!file(to)) return { ok: true };
      if (to.file === '/dev/null') return { ok: true, nul: true };
      const at = xfer.redirOpen(to.file, to.append);
      return at ? { ok: true, at, to } : { ok: false };
    };
    const opened = [];
    for (const s of segs) {
      if (s.in) { const r = readFile(s.in); if (r.err) { print(`bash: ${s.in}: ${r.err}`, 'bad'); return false; } s.inLines = r.lines; }
      const o = open(s.out), e = open(s.err);
      if (!o.ok || !e.ok) return false;
      opened.push({ o, e });
    }
    const w0 = shellWords(first.text, vars), prog = (w0[0] === 'sudo' ? w0[1] : w0[0]) || '';
    asRoot = w0[0] === 'sudo';
    // 中間那一段自己有 > 檔名：它的輸出進了檔案，下一段拿到的是空的
    const tap = (x) => ({ ok: true, name: '', stream: true, files: [], err: [], run: (lines, final) => { if (final && x.at) xfer.redirWrite(x.at, lines.map((l) => l.t), x.to.append, 'other'); return { lines: [], err: [], status: 0, closed: false }; } });
    const quiet = (f) => ({ ...f, err: [], run: (l, fin) => ({ ...f.run(l, fin), err: [] }) });
    const chain = [];
    // 管線右邊的 iptables 那一家（iptables-save | sudo iptables-restore）：左邊的程式結束了才拿到全部的輸入、才執行（sudo 在 bash 啟動管線的時候就開始了）
    let pRef = null;
    const iptSink = (words, text) => {
      const sudo = words[0] === 'sudo', argv = sudo ? words.slice(1) : words, base = String(argv[0] || '').replace(/^.*\//, '');
      if (sudo) sudoLog(text);
      return { ok: true, name: base, stream: false, files: [], err: [], run: (lines, final) => {
        if (!final) return { lines: [], err: [], status: 0, closed: false };
        // nft 只有 -f - / -f /dev/stdin 才讀標準輸入
        const r = base === 'nft' ? nftRun(sudo, argv, lines.map((l) => l.t)) : base === 'ufw' ? ufwRun(sudo, argv, lines.map((l) => l.t)) : iptRun(sudo, argv, IPT_STDIN.has(base) ? lines.map((l) => l.t) : null);
        for (const h of r.hints) if (pRef) pRef.hints.push({ t: h, c: 'hint' });
        return { lines: r.out.map((t) => ({ t, c: 'pre' })), err: r.err, status: r.code, closed: false };
      } };
    };
    const isIpt = (words) => { const w = words[0] === 'sudo' ? words[1] : words[0], b = String(w || '').replace(/^.*\//, ''); return IPT_PROGS.has(b) || b === 'nft' || b === 'ufw'; };
    if (n > 1 && file(first.out)) chain.push(tap(opened[0].o));
    for (let i = 1; i < n; i++) {
      // 最後一段的輸出直接上畫面（沒有 > 檔名、不是 $( ) 收起來的）：grep --color=auto 會上色
      const sa = segAssign(segs[i].text), sw = shellWords(sa.text, vars);
      let f = isIpt(sw) ? iptSink(sw, sa.text) : pipeFilter(sw, { ...env, environ: { ...env.environ, ...sa.over }, tty: ttyOut && i === n - 1 && !segs[i].out });
      if (opened[i].e.nul) f = quiet(f);
      else for (const e of f.err) print(e, 'bad');
      chain.push(f);
      if (i < n - 1 && file(segs[i].out)) chain.push(tap(opened[i].o));
    }
    const lastSeg = segs[n - 1], lo = opened[n - 1].o, e0 = opened[0].e;
    // $( … )：最後的輸出收起來（最後一段自己有 > 的話，輸出進了檔案，收到的是空的）
    if (collect && !lastSeg.out) chain.push({ ok: true, name: '', stream: true, files: [], err: [], collect: true, run: (lines) => { for (const l of lines) collect.push(l.t); return { lines: [], err: [], status: null, closed: false }; } });
    const out = file(lastSeg.out) && lo.at ? { write: (lines, kind) => xfer.redirWrite(lo.at, lines, lo.to.append, kind || 'other') } : null;
    const err = first.err === 'out' ? 'out' : e0.nul ? 'null' : e0.at ? { write: (lines) => xfer.redirWrite(e0.at, lines, e0.to.append, 'other') } : 'tty';
    const p = pipeNew(app, dev.id, { prog, chain, err, out, outNull: file(lastSeg.out) && !!lo.nul });
    pRef = p;
    p.outName = file(lastSeg.out) && lo.at ? lastSeg.out.file : '';
    p.rest = segs.slice(1).map((s) => s.text);
    const end = () => { const r = pipeFlush(app, dev.id, true); return r && r.status ? false : undefined; };
    // 第一段自己就是過濾器（grep x 檔名 | wc -l、wc -l < 檔名）：在這裡跑，讀檔案或 < 的內容
    if (FILTER_PROGS.has(prog) || (PIPE_PROGS.has(prog) && first.inLines)) {
      if (!findProg(w0[0] === 'sudo' ? 'sudo' : prog, { noHash: n > 1 || !!collect })) return false;
      let f0 = pipeFilter(w0[0] === 'sudo' ? w0.slice(1) : w0, { ...env, tty: ttyOut && n === 1 && !first.out });
      if (e0.nul) f0 = quiet(f0);
      else for (const e of f0.err) print(e, 'bad');
      if (f0.ok && !f0.files.length && !f0.noInput && !first.inLines) print(KEYBOARD(w0[0] === 'sudo' ? w0.slice(1) : w0), 'hint');
      p.chain = [f0, ...chain];
      p.buf = (first.inLines || []).map((t) => ({ t, c: 'pre' }));
      return end();
    }
    // ssh 帶著指令：可能要先問密碼（那是 /dev/tty，不經過管線），輸出等登入之後才來（execOnce）
    if (prog === 'ssh') {
      await run(first.text, true, p);
      if (pipeOf(app, dev.id) === p && !remote()) return end();
      return p.done && p.status ? false : undefined;
    }
    // 指令可能要等一陣子（連線卡住、ftp> 等你輸入）：一邊等一邊看 —— 變成互動的就不接管線；新的說明馬上印出來（不用等指令結束才知道它卡住了）
    p.capturing = true;
    iptStdin = IPT_STDIN.has(String(prog).replace(/^.*\//, '')) || ['nft', 'ufw'].includes(String(prog).replace(/^.*\//, '')) ? first.inLines || null : null;
    const job = run(first.text, true, true);
    let settled = false;
    job.then(() => { settled = true; }, () => { settled = true; });
    try {
      while (!settled) {
        await Promise.race([job, new Promise((ok) => setTimeout(ok, 60))]);
        if (settled || pipeOf(app, dev.id) !== p) break;
        if (interactive()) { releasePipe(p); draw(); return undefined; }
        if (p.hints.length > p.hintShown) { pipeFlush(app, dev.id, false); draw(); }
      }
      await job;
    } finally { p.capturing = false; }
    if (pipeOf(app, dev.id) !== p) return p.status ? false : undefined; // 已經被中斷了
    // ping 還在跑：之後每一行都進管線（ui/jobs.js），一行一行處理的程式馬上印
    if (jobOf(app, dev.id)) { pipeFlush(app, dev.id, false); return undefined; }
    if (interactive()) { releasePipe(p); return undefined; }
    return end();
  }
  /** 會等使用者輸入（ftp>、sftp>、密碼、telnet、terraform 問 yes）：這個模擬不接管線 */
  const interactive = () => !!(remote() || xfer.active() || (dev.tf && (app.tfAsk || {})[dev.id]) || (app.ufwAsk || {})[dev.id]);
  /** 不接管線了：已經印的照原樣放回畫面，之後照一般的方式印 */
  function releasePipe(p) {
    p.done = true;
    if (app.termPipe[dev.id] === p) delete app.termPipe[dev.id];
    for (const l of p.buf) raw(l.t, l.c);
    for (const x of p.hints.slice(p.hintShown)) raw(x.t, x.c);
    print('  ↳ 這個指令會等你輸入（互動的）：這個模擬只把跑完就結束的指令接到管線或檔案，這裡照一般的方式執行', 'hint');
  }

  // sudo 的 PAM session：指令跑完才 session closed（指令自己寫進 journal 的在中間）
  const sudoOpen = [];
  const run = async (line, chained, bare) => {
    const n0 = sudoOpen.length;
    try { return await run0(line, chained, bare); }
    finally {
      while (sudoOpen.length > n0) jrAdd(st(), dev.id, { k: 'sudo-end', ...sudoOpen.pop() });
      if (!chained) await typeAhead();
    }
  };
  // 回到提示字元：tty 的輸入佇列裡還沒讀的（nmap 跑的時候按的，它最後一次讀鍵之後才按）由 bash（readline）讀（readAhead）——
  // 字接在這一行後面（排在 nmap 結束之後才打的前面），Enter 就執行，後面的留給下一個讀的人
  const typeAhead = async () => {
    const q = (app.ttyQ || {})[dev.id];
    if (!q || !q.length || jobOf(app, dev.id)) return;
    const r = readAhead(q, hist, hi);
    hi = r.hi;
    if (r.line != null) { hist.push(r.line); hi = hist.length; await run(r.line); return; }
    input.value = r.buf + input.value;
    draw();
  };
  const run0 = async (line, chained, bare) => {
    // 前一個指令（ping、卡住的連線）還在跑：真的終端機要先按 Ctrl+C。這裡直接幫忙停掉，再執行新的指令
    if (!chained) jobStop(app, dev.id);
    if (remote()) { remoteInput(line); draw(); return; }
    // scp / sftp 在問主機金鑰或密碼，或是 sftp> / tftp> / ftp> 的互動模式：這一行是給它的
    if (xfer.active()) { const r = await xfer.input(line); draw(); if (r === false) return false; return; }
    // terraform apply 在等 yes / no
    if (dev.tf && (app.tfAsk || {})[dev.id]) { tfAnswer(app, dev, line, print); ctx.commit(false); draw(); return; }
    // ufw 在問 Proceed with operation (y|n)?（delete NUM、reset）：這一行是回答
    if ((app.ufwAsk || {})[dev.id]) { ufwAnswer(line); draw(); return; }
    if (!chained) {
      print(PS() + ' ' + line, 'cmd');
      pipeAbort(app, dev.id, true);
      ((app.bashHist ||= {})[dev.id] ||= []).push(line);
      // a; b、a && b、a || b：一個一個照順序做，看前一個的結束狀態決定要不要做下一個（只有一個指令也走這裡，記下 $?）。
      // bash 讀進來的時候先展開別名（ll → ls -alF → ls --color=auto -alF）
      const r = await runList(aliasExpand(line, bashOf().alias));
      draw();
      return r;
    }
    // a | b、a > 檔名、2>/dev/null（ui/term-pipe.js）：bash 先切管線與重新導向，再執行每一段
    if (!bare && !isEcnSysfs(line)) { const pl = splitPipeline(line); if (pl) { const r = await runPipe(pl); draw(); return r; } }
    // X=1、X=1 cmd、env X=1 cmd、sudo X=1 cmd（ui/term-env.js）：bash 先展開指令的參數（用舊的值），才把 X=1 放進那一個指令的環境；
    // 只有 X=1 的話是這個 shell 的變數（沒有 export，另外執行的程式看不到）
    let cmdEnv = null;
    {
      const lead = /^\s*sudo\s+/.exec(line), a = splitAssign(lead ? line.slice(lead[0].length) : line);
      if ((a.assigns.length || a.viaEnv) && !(lead && !a.rest)) {
        let vars = shVars();
        const vals = {};
        for (const x of a.assigns) {
          const v = assignValue(x.raw, vars), nv = x.append ? (vars[x.name] ?? '') + v : v;
          vals[x.name] = nv; vars = { ...vars, [x.name]: nv };
        }
        if (!a.rest && !a.viaEnv && !lead) {
          const sh = bashOf();
          for (const [k, v] of Object.entries(vals)) if (sh.vars[k] !== v) varTick++;
          Object.assign(sh.vars, vals);
          if ('PATH' in vals && sh.hash) sh.hash.length = 0; // sv_path：PATH 設定了（值一樣也算）就 hash -r
          if (csLast != null) setCode(csLast);
          if ('TZ' in vals && !sh.exp.has('TZ') && !app.tzVarTold) { app.tzVarTold = true; print('  ↳ TZ 現在只是這個 shell 的變數：沒有 export，date 這種另外執行的程式看不到。export TZ，或只給一個指令：TZ=' + vals.TZ + ' date', 'hint'); }
          return;
        }
        if (!a.rest) { setCode(envBuiltin(bashOf(), 'env', [], { print, pwd: pwd(), overlay: { ...ncclEnv(dev), ...vals } })); return; }
        cmdEnv = vals;
        line = (lead ? lead[0] : '') + a.rest;
      }
    }
    // bash 先展開參數（$X、${X}、$?、指令替換的結果）才執行：引號外面的照空白切開、空的不算一個字。大部分的指令直接拿這一行切空白，
    // 所以有 $ 的話整行照 bash 的規則展開，再把每個字組回去（有空白或特殊字元的加上引號，後面照 bash 讀的指令拿到的還是同一個字）
    if (line.includes('$') && !isEnvLine(dev, String(line.trim().split(/\s+/)[line.trim().startsWith('sudo ') ? 1 : 0] || '').toLowerCase(), line)) {
      const q = (x) => (x !== '' && !/[\s'"\\$`;&|<>()]/.test(x) ? x : !/["\\$`]/.test(x) ? `"${x}"` : `'${x.split("'").join("'\\''")}'`);
      line = shellWords(line, shVars()).map(q).join(' ');
    }
    const parts = line.trim().split(/\s+/);
    const sudo = parts[0] === 'sudo' && parts.length > 1;
    if (sudo) parts.shift();
    asRoot = sudo;
    const [cmd, ...args] = parts;
    const c = (cmd || '').toLowerCase();
    {
      const pp = bare ? pipeOf(app, dev.id) : null, std = stdOnce;
      stdOnce = false;
      if (!findProg(sudo ? 'sudo' : cmd, { noHash: !!pp && ((pp.rest || []).length > 0 || pp.chain.some((f) => f.collect)), env: cmdEnv, std })) { draw(); return; }
    }
    if (sudo && KHOST() !== HOST) sudoHostWarn();
    if (sudo) sudoLog(line);
    // touch -d "2025-12-25 10:00"、ls 'my file.txt'：引號裡的空白不切開（bash 先處理引號），~ 換成家目錄；touch、ls 的時間照 TZ；
    // ls 只展開沒有加引號的萬用字元（ls '*.txt' 是找叫做 *.txt 的檔案）
    const homeArgs = () => {
      const e = envOf(bashOf(), pwd(), cmdEnv), globs = [], full = c === 'touch' || c === 'ls', n = sudo ? 2 : 1;
      const words = full ? shellWords(line, shVars(), { globs, home: `/home/${USER}` }).slice(n) : args;
      return { words, o: { sudo, zone: e.TZ != null ? tzEnv(e.TZ) : hostZone(dev), env: e, globs: c === 'ls' ? globs.slice(n) : null, host: HOST } };
    };
    if (c === 'help' && args.length && args.every((a) => HELP_TOPICS.has(a))) {
      // bash 的 help：內建指令的說明（和 type --help 一樣）
      for (const a of args) builtinHelp(a).forEach((l) => print(l, 'pre stdout'));
    }
    else if (c === 'type' || c === 'hash' || c === 'command' || c === 'which') {
      // bash 5.2 的 type / command / hash 與 Debian 的 which（ui/term-type.js）
      const words = shellWords(line, shVars()).slice(sudo ? 2 : 1), tc = typeCtx(cmdEnv || undefined);
      const out = (r) => { for (const l of r.lines) print(l.t, l.e ? 'bad stderr' : 'pre stdout'); setCode(r.code); };
      if (sudo && c !== 'which') { print(`sudo: ${c}: command not found`, 'bad stderr'); setCode(1); }
      else if (c === 'type') out(typeBuiltin(words, tc));
      else if (c === 'hash') out(hashBuiltin(words, tc));
      else if (c === 'which') {
        // which 是另外執行的程式（sh 腳本）：看的是環境變數的 PATH；sudo 的話是 sudoers 的 secure_path
        const env = envOf(bashOf(), pwd(), cmdEnv), p = sudo ? '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin' : env.PATH;
        out(whichCmd(words, tc, p, pathSearch('which', sudo ? p : tc.vars.PATH, tc)[0] || '/usr/bin/which'));
      } else {
        const r = commandBuiltin(words, tc);
        if (r.lines) out(r);
        else {
          // command ls：跳過別名（第一個字是 command，ls 不展開）直接執行；-p 照 /bin:/usr/bin 找
          const m = /^\s*command((?:\s+-p+)*)(?:\s+--)?\s+/.exec(line);
          if (m) { stdOnce = r.stdpath; const res = await run(line.slice(m[0].length), true, bare); stdOnce = false; return res; }
          print('  ↳ 這個模擬的 command 只接 -p、-v、-V', 'hint');
        }
      }
    }
    else if (c === 'help' || c === '?') {
      HELP.forEach((x) => print(x, 'dim'));
      if (rdmaNics(dev).length) RDMA_HELP.forEach((x) => print(x, 'dim'));
      if ((dev.mounts || []).length) NFS_HELP.forEach((x) => print(x, 'dim'));
      if (rpcInstalled(dev)) RPC_HELP.forEach((x) => print(x, 'dim'));
      if ((dev.services || []).some((x) => x.proto === 'tcp')) KERN_HELP.forEach((x) => print(x, 'dim'));
      DNSX_HELP.forEach((x) => print(x, 'dim'));
      XFER_HELP.forEach((x) => print(x, 'dim'));
      if (dev.ifaces.some((x) => x.bind.t === 'wlan')) print(IW_HELP, 'dim');
      if (hasFc(dev)) print(FC_HOST_HELP, 'dim');
      if (isDnsServer(dev)) DNSX_SERVER_HELP.forEach((x) => print(x, 'dim'));
      if (dev.web && dev.web.acme) print('  sudo certbot certificates / sudo certbot renew [--dry-run]   Let\'s Encrypt 的憑證與續約（HTTP-01 要從網際網路連得到 TCP 80）', 'dim');
      if ((dev.apps || []).includes('api')) print('  curl -k -u 帳號:密碼 -H "Accept: application/yang-data+json" https://<IP>/restconf/data/…   呼叫 REST API（-X 方法、-d 內容、-i 顯示標頭）', 'dim');
      if ((dev.apps || []).includes('api')) print('  netconf-console2 --host=<IP> --port=830 -u 帳號 -p 密碼 --hello | --get-config   NETCONF（SSH 的 830 埠；edit-config 用 API 分頁）', 'dim');
      if (dev.git) { print('  ./backup.sh             用 SSH 把每台設備的 running-config 抓回工作目錄', 'dim'); print('  git status | diff | add | commit -m "說明" | log [--oneline] [-p] | show <版本> | blame <檔名> | restore <檔名>', 'dim'); print('  ls / cat / head / tail <檔名>   工作目錄裡的設定檔', 'dim'); }
      if (dev.tf) { print('  terraform init | validate | plan | apply [-auto-approve]   Terraform（main.tf 也可以在 Terraform 分頁編輯）', 'dim'); print('  terraform import <位址> <ID> · terraform state list · ls / cat main.tf', 'dim'); }
      if (dev.ansible) { print('  ansible-playbook -i inventory.ini <playbook> [--check] [-v] [--limit 主機]   執行 playbook', 'dim'); print('  ls / cat <檔名>          列出 / 顯示控制主機上的檔案', 'dim'); }
      if (dev.py) { print('  python3 <檔名>          執行 Python 腳本（腳本可以在 Python 分頁編輯）', 'dim'); print('  python3 --version · pip list · ls / cat <檔名>', 'dim'); }
      if (dev.docker) {
        print('  docker ps [-a]          列出容器；PORTS 欄是發佈的連接埠（主機:埠->容器埠）', 'dim');
        print('  docker run -d --name <名稱> -p [位址:]主機埠:容器埠 <映像檔>   建立並啟動容器', 'dim');
        print('  docker stop / start / restart / rm [-f] / port / logs / inspect <容器>', 'dim');
        print('  docker images、docker network ls', 'dim');
      }
    }
    else if (c === 'ssh' || (c === 'telnet' && args[0] && (args[1] == null || args[1] === '23') && !args[0].includes(':'))) {
      // ssh admin@10.0.99.1、ssh -l admin 10.0.99.1、telnet 10.0.99.1
      let user = '', target = '';
      // ssh 的選項：-i <金鑰檔>、-v、-o ConnectTimeout=5 / PubkeyAuthentication=no / PasswordAuthentication=no / BatchMode=yes / StrictHostKeyChecking=…（ui/term-sshkey.js）
      const auth = c === 'ssh' ? sshAuthOpts(args) : null, rest = auth ? auth.rest : [...args], timeout = auth ? auth.timeout : 0;
      // 選項可以寫在主機的前面或後面（ssh 10.0.99.1 -l admin）；-l 後面是帳號、-p 後面是埠號，都不是主機。
      // ssh：主機後面第一個不是選項的字開始，是要在對方執行的指令（ssh admin@10.0.99.1 show version）—— 指令裡的 -l 不算 ssh 的選項
      let k = 0, j = 0, exec = '';
      const opt = (i) => { if (rest[i] === '-l') { user = rest[i + 1] || ''; return 2; } return c === 'ssh' && rest[i] === '-p' ? 2 : 1; };
      while (k < rest.length && rest[k].startsWith('-')) k += opt(k);
      target = rest[k] || '';
      if (c === 'ssh' && target) {
        for (j = k + 1; j < rest.length && rest[j].startsWith('-');) j += opt(j);
        // 本機的 bash 先處理這一行：引號裡的是同一段、引號本身拿掉（"show running-config | include aaa" 整段送到設備）；
        // 引號外面的 | 是本機的管線（ssh 的輸出送給 | 後面那個本機的程式），> / >> 是把輸出存成本機的檔案
        const sp = sshRemote(rest.slice(j)), pp = bare && bare.prog === 'ssh' ? bare : null;
        exec = sp.cmd;
        if (pp) {
          const miss = pp.chain.find((f) => f.missing), tail = pp.rest || [];
          if (miss) print(`  ↳ 沒加引號的 | 是本機 bash 的管線：ssh 的輸出被送給本機的「${miss.name}」（電腦上沒有這個程式），畫面上什麼都不會有。要在設備上過濾，整條指令加引號：ssh ${rest[k]} "${[exec, ...tail].join(' | ')}"`, 'hint');
          else if (pp.chain.length && !app.sshPipeTold) { app.sshPipeTold = true; print(`  ↳ 沒加引號的 | 是本機 bash 的管線：${pp.chain[0].name} 在這台電腦上執行，過濾的是 ssh 帶回來的整份輸出（加引號的 "show … | include …" 是在設備上過濾，送回來的就只有那幾行）`, 'hint'); }
          if (exec) auth.pipe = pp;
          else { pipeAbort(app, dev.id, true); print('  ↳ 互動的 ssh（沒有帶著指令）在這個模擬裡不接管線：照一般的方式登入', 'hint'); }
        }
        // -t：要一個終端機（pty），結束時 ssh 會印 Connection to … closed.
        auth.exec = exec;
        auth.tty = rest.slice(0, j).some((x) => /^-[46AaCfGgKkMNnOqrsTtVvXxYy]+$/.test(x) && x.includes('t'));
      }
      if (target.includes('@')) [user, target] = target.split('@');
      if (!target || (c === 'ssh' && !user)) print(c === 'ssh' ? '用法：ssh [-i <金鑰檔>] [-v] [-t] [-o ConnectTimeout=秒] <帳號>@<IP> [<在對方執行的指令>]，例如 ssh admin@10.0.99.1、ssh admin@10.0.99.1 show ip interface brief' : '用法：telnet <IP>', 'warn');
      else if ((await startRemote(line, c, target, user, timeout, auth)) === false) return stop();
    }
    else if (XFER_CMDS.has(c)) {
      if ((await xfer.cmd(c, args, line)) === false) return stop();
      // a && b：scp 還在問密碼、sftp / tftp / ftp 還在互動模式的時候，後面的等它結束才做（runOne）
    }
    else if (c === 'clear') logs.length = 0;
    else if (c === 'true' || c === ':') { /* 什麼都不做，結束狀態 0 */ }
    else if (c === 'printf') {
      // bash 的 printf 內建指令（ui/term-printf.js，照 printf.def）：格式重複用到參數用完、%b %q %(…)T、-v 存進變數；
      // stdout 一行一行送出，錯誤訊息出現在還沒送出去的那一行前面
      const w = shellWords(line, shVars()).slice(sudo ? 2 : 1);
      const t = deviceTime(st(), dev), env = envOf(bashOf(), pwd(), cmdEnv), zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(dev);
      const r = printfCmd(w, { strftime: (f, ms) => strftime(f, ms, zone), now: t.ms });
      setCode(r.code);
      if (r.help) r.help.forEach((l) => print(l, 'pre stdout'));
      for (const e of r.events) { if (e.err) print(e.err, 'bad stderr'); else emitText(e.out); }
      const sh = bashOf();
      for (const [k, v] of [...(r.assign ? [r.assign] : []), ...r.vars]) { if (sh.vars[k] !== v) varTick++; sh.vars[k] = v; }
      if (r.arrayRef && !app.arrayTold) { app.arrayTold = true; print('  ↳ 這個模擬的 bash 沒有陣列：printf -v a[1] 的結果不會留著（用一般的變數：printf -v x …）', 'hint'); }
    }
    else if (c === 'let') {
      // bash 的 let（let.def）：每個參數是一個式子（ui/term-arith.js），照順序算、第一個錯誤就停；最後一個是 0 的話結束狀態 1
      if (sudo) { print('sudo: let: command not found', 'bad'); setCode(1); }
      else {
        const args = shellWords(line, shVars()).slice(1);
        if (args[0] === '--') args.shift();
        const r = letCmd(args, arithEnv('let'));
        if (r.err) print(r.err, 'bad');
        setCode(r.code);
      }
    }
    else if (c === 'test' || c === '[') {
      // bash 的 test / [（ui/term-test.js）：參數照 bash 展開（"$X" 是一個字，空的也算；沒加引號的空變數就不見了 —— [ $X = a ] 的經典錯誤）
      const w = shellWords(line, shVars());
      if (w[0] === 'sudo') w.shift();
      const home = bashOf().vars.HOME || '';
      const sys = (p) => {
        const q = p.replace(/\/+$/, '') || '/';
        if (/^\/dev\/(null|zero|tty|random|urandom)$/.test(q)) return { type: 'c', size: 0, r: true, w: true, id: q };
        if (['/', '/etc', '/tmp', '/home', '/usr', '/usr/bin', '/usr/sbin', '/usr/local', '/bin', '/sbin', '/var', '/var/log', '/var/tmp', '/dev', '/proc', '/opt', '/srv', '/boot', '/mnt', '/media', '/run', '/sys'].includes(q)) return { type: 'd', size: 4096, r: true, w: q === '/tmp' || q === '/var/tmp', x: true, k: q === '/tmp' || q === '/var/tmp', id: q };
        if (q === '/root') return { type: 'd', size: 4096, id: q };
        if (/^\/etc\/(resolv\.conf|hosts|hostname|os-release|passwd|group|fstab|timezone|localtime|services|protocols)$/.test(q)) return { type: 'f', size: 128, r: true, id: q };
        if (/^\/etc\/(shadow|sudoers)$/.test(q)) return { type: 'f', size: 128, id: q };
        if (q === '/bin/bash' || q === '/bin/sh' || q === '/usr/bin/bash') return { type: 'f', size: 1446024, r: true, x: true, id: q };
        return null;
      };
      // 家目錄和 /tmp 底下的看模擬的檔案，其他的絕對路徑看常見的系統檔案
      const stat = (p) => (p.startsWith('/') && p !== home && !p.startsWith(home + '/') && !/^\/tmp(\/|$)/.test(p) ? sys(p) : xfer.statKind(p));
      const r = testCmd(w[0], w.slice(1), { stat, vars: bashOf().vars, tty: (n) => n === 0 || n === 2 || (n === 1 && !piped()) });
      if (r.err) print(r.err, 'bad');
      setCode(r.code);
      if (r.err && !app.testErrTold) {
        app.testErrTold = true;
        print(/unary operator expected|binary operator expected|too many arguments/.test(r.err) ? '  ↳ [ 是一個指令，括號裡的每一個字都是它的參數：變數要加雙引號（[ "$X" = up ]），沒有值的時候才不會少一個字；= 的兩邊要有空白' : '  ↳ -eq、-lt、-gt 這些是比數字的，兩邊都要是整數；比字串用 = 或 !=', 'hint');
      }
    }
    else if (c === 'false') setCode(1);
    else if (c === 'seq') {
      // coreutils 9.4 的 seq（ui/term-text.js）：輸出標成 stdout（-f 'Usage: %g' 這種也不會被當成錯誤訊息）
      const r = seqCmd(shellWords(line, shVars()).slice(sudo ? 2 : 1));
      r.err.forEach((l) => print(l, 'bad'));
      r.out.forEach((l) => print(l, 'pre stdout'));
      // 管線後面的程式已經不讀了（seq inf | head -3）：真的 seq 收到 SIGPIPE 就安靜地結束，不用說明
      const pp = pipeOf(app, dev.id), shut = r.hint && pp && pp.capturing && runChain(pp.chain, pp.buf, false).closed;
      if (r.hint && !shut) print(`  ↳ seq 印了 ${SEQ_MAX} 個數字就停了：這個模擬一次最多印這麼多（真的 seq 會一直印到最後一個，seq inf 會印到你按 Ctrl+C 或管線後面的程式不再讀為止）`, 'hint');
      setCode(r.code);
    }
    else if (c === 'dircolors') {
      // coreutils 9.4 的 dircolors（ui/term-dircolors.js）：-b 印出 ~/.bashrc 用 eval 設定 LS_COLORS 的那一段；FILE 讀家目錄裡的檔案
      const words = shellWords(line, shVars(), { home: `/home/${USER}` }).slice(sudo ? 2 : 1);
      const r = dircolorsRun(words, { env: envOf(bashOf(), pwd(), cmdEnv), read: (n) => { const x = xfer.readText(n); return x.err ? { err: x.err } : { lines: x.lines || [] }; } });
      r.err.forEach((l) => print(l, 'bad'));
      r.out.forEach((l) => print(l, 'pre stdout'));
      setCode(r.code);
    }
    else if (c === 'sleep') {
      // coreutils 的 sleep：照模擬時鐘等（時間暫停的時候不會往下數），Ctrl+C 中斷是 130
      const r = parseSleep(shellWords(line, shVars()).slice(sudo ? 2 : 1));
      if (r.text) r.text.forEach((l) => print(l, 'pre'));
      else if (r.err) { r.err.forEach((l) => print(l, /^sleep: /.test(l) ? 'bad' : '')); setCode(1); }
      else {
        if (app.paused) print('  ↳ 模擬時間暫停中：按上方的繼續，sleep 才會往下數', 'hint');
        if ((await sleepSim(r.secs)).aborted) return stop();
      }
    }
    else if (WIN_CMD[c]) {
      print(`${cmd}: command not found`, 'warn');
      print('  ↳ 那是 Windows 的指令。這台是 Linux：' + WIN_CMD[c], 'hint');
    } else if (NET_TOOLS[c]) {
      // Ubuntu 的原話
      print(`Command '${cmd}' not found, but can be installed with:`, 'warn');
      const pkg = c === 'iwconfig' ? 'wireless-tools' : 'net-tools';
      print(`sudo apt install ${pkg}`, 'warn');
      print(`  ↳ ${cmd} 屬於舊的 ${pkg}，新的 Linux 預設沒有裝：改用 ${NET_TOOLS[c]}`, 'hint');
    }
    else if (c === 'date') {
      // GNU coreutils 9.4 的 date（ui/term-date.js）：+FORMAT、-d、-u、-I、-R、-s …；引號由 bash 先處理
      const t = deviceTime(st(), dev), off = !!dev.clock && (dev.clock.sync === false || !hostOnline(st(), dev)), argv = shellWords(line, shVars()).slice(sudo ? 2 : 1);
      const env = envOf(bashOf(), pwd(), cmdEnv), zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(dev);
      const r = dateCmd(argv, {
        now: t.ms + (app.subSec ? app.subSec() * 1000 + Math.random() * 0.1 : 0), tz: zone, root: sudo, fileTime: (n) => xfer.statTime(n),
        readFile: (n) => { const x = xfer.readText(n); return x.err || x.binary ? null : x.lines.join('\n') + '\n'; },
      });
      for (const l of r.lines) print(l.t, l.err ? 'bad stderr' : off && !r.info ? 'warn stdout' : 'stdout');
      setCode(r.code);
      for (const h of r.hints) print('  ↳ ' + h, 'hint');
      if (r.set != null) {
        // sudo date -s：自動校時關著的話，時鐘就一直差這麼多；開著的話 systemd-timesyncd 對時又改回正確的時間（這裡馬上就改回來）
        if (off) { setHostTime(st(), dev, r.set); ctx.commit(true); }
        print(off && dev.clock.sync !== false ? '  ↳ 時鐘改好了。自動校時開著，等這台有網路的時候會再對一次時' : off ? '  ↳ 時鐘改好了：這台電腦的自動校時是關的，時間會一直照這樣走（timedatectl、HTTPS 憑證的有效期間都用這個時間）' : '  ↳ 自動校時（systemd-timesyncd）開著：下一次對時就會把時間改回正確的（這裡馬上就改回來了）。要固定在這個時間，先 sudo timedatectl set-ntp false', 'hint');
      }
      if (r.code === 0 && !app.dateFmtTold && !argv.length) { app.dateFmtTold = true; print('  ↳ 指定格式：date +%F（2026-01-05）、date +%s（從 1970 年起的秒數）、date -Iseconds、date -d yesterday、date -u（UTC）', 'hint'); }
      if (off && r.set == null && r.code === 0 && !r.info && !(app.dateOffTold ||= {})[dev.id] && (app.dateOffTold[dev.id] = true)) print(dev.clock.sync !== false ? '  ↳ 自動校時開著，可是這台現在沒有網路，對不了時：時間可能不準。先用 sudo timedatectl set-time 手動改' : '  ↳ 這台電腦的自動校時是關的（timedatectl 看得到）：時間可能不準，HTTPS 憑證的有效期間也是用這個時間判斷。sudo timedatectl set-ntp true 打開，或到「網路設定」分頁打開自動校時', 'hint');
    }
    else if (HOSTNAME_PROGS.includes(c) || c === 'getent') {
      // hostname 3.23（dnsdomainname、domainname、nisdomainname、ypdomainname 是同一支程式）與 glibc 的 getent（ui/term-id.js）
      const words = shellWords(line, shVars()).slice(sudo ? 2 : 1), logs = [], hops = [];
      let traced = null;
      // DNS 查詢（nsswitch.conf 的 hosts: files dns）：跟 ping 一樣用本機的快取；IPv6 的關卡才問 AAAA
      const dnsQ = (n, fam) => {
        if (fam === 6 && !st().v6) return { err: 'noname' };
        const r = resolveName(st(), dev.id, n, 0, fam === 6 ? { type: 'AAAA' } : {});
        logs.push(...r.log); hops.push(...r.hops); traced = r;
        if (r.ok) return { ok: true, ip: fam === 6 ? fmtIp6(r.ip6) : fmtIp(r.ip), canon: r.canonical || n };
        return { err: eaiAgain(r) ? 'again' : r.nodata ? 'nodata' : 'noname' };
      };
      const ptrQ = (ip) => { const x = parseIp(ip); if (x == null) return null; const r = dnsQuery(st(), dev.id, ptrName(x), 'PTR'); logs.push(...r.log); hops.push(...r.hops); traced = r; return r.ok && r.records[0] ? String(r.records[0].value).replace(/\.$/, '') : null; };
      // hostname -I：每張網路卡上的位址（getifaddrs 的順序：先是每張網路卡的 IPv4，再是 IPv6；lo 與 IPv6 的 link-local 不算）
      const v4s = [...dev.ifaces.filter((i) => i.rt && i.rt.ip != null).map((i) => fmtIp(i.rt.ip)), ...(dev.docker ? ['172.17.0.1'] : [])];
      const v6s = dev.ifaces.flatMap((i) => (i.rt && i.rt.v6 && i.rt.v6.ll != null ? addrs6(i.rt.v6).map((a) => fmtIp6(a.ip)) : []));
      const kc = (app.kernNis ||= {});
      const ctx = { user: USER, docker: !!dev.docker, root: sudo, dev, host: KHOST(), etcHost: HOST, nis: kc[kernKey()] ?? null, addrs: [...v4s, ...v6s], has4: v4s.length > 0, has6: hasGlobal6(st(), dev),
        dns: dnsQ, ptr: ptrQ, readFile: (p) => { const x = readFile(p); return x.err ? null : x.lines; },
        setHost: (n) => setKHost(n), setNis: (n) => { kc[kernKey()] = n; } };
      const r = c === 'getent' ? getentCmd(words, ctx) : hostnameCmd(c, words, ctx);
      for (const l of r.lines) print(l.t, l.h ? 'hint' : l.e ? 'bad stderr' : 'pre stdout');
      if (traced) app.showTrace(`${dev.name}> ${line}`, logs, hops, traced);
      if (c === 'hostname' && sudo && r.code === 0 && words.some((w) => !w.startsWith('-')) && !app.hostSetTold && (app.hostSetTold = true))
        print(`  ↳ 改的是核心的主機名稱（hostname、uname -n 看得到）：提示字元的 ${HOST} 是 bash 啟動時讀的，/etc/hostname 也沒有改，重新開機就回到原來的名稱（要一直用新的名稱：sudo hostnamectl set-hostname）`, 'hint');
      setCode(r.code);
    }
    else if (c === 'echo' && !isEnvLine(dev, c, line) && !isEcnSysfs(line)) {
      // bash 內建的 echo（echo.def，ui/term-printf.js）：-n 不換行（下一個輸出或提示字元接在同一行）、-e 照 ansicstr 的跳脫（\t \x41 \0101 \e[31m、\c 之後都不印）；
      // 引號與 $HOME 這類變數由 bash 先處理
      const w = shellWords(line, shVars()).slice(sudo ? 2 : 1);
      setCode(0);
      emitText(echoText(w));
    }
    else if (c === 'history') {
      // bash 的 history：這個終端機打過的指令（登入到設備之後打的不算，那是設備的命令列）；history N 只列最後 N 個、-c 清掉
      const H = ((app.bashHist ||= {})[dev.id] ||= []);
      if (args[0] === '-c') H.length = 0;
      else if (args[0] && !/^\d+$/.test(args[0])) print(`bash: history: ${args[0]}: numeric argument required`, 'bad');
      else { const from = Math.max(0, H.length - (args[0] ? +args[0] : H.length)); H.slice(from).forEach((x, i) => print(`${String(from + i + 1).padStart(5)}  ${x}`, 'pre')); }
    }
    else if (FILTER_PROGS.has(c)) filterAlone(line, cmdEnv);
    else if (c === 'whoami' || c === 'uname' || c === 'id' || c === 'groups') {
      // coreutils 的 uname / id / groups / whoami（ui/term-id.js）：sudo 的話有效的使用者是 root
      const words = shellWords(line, shVars()).slice(sudo ? 2 : 1), ic = { user: USER, docker: !!dev.docker, root: sudo, dev };
      const r = c === 'uname' ? unameCmd(words, { host: KHOST() }) : c === 'id' ? idCmd(words, ic) : c === 'groups' ? groupsCmd(words, ic) : whoamiCmd(words, ic);
      for (const l of r.lines) print(l.t, l.e ? 'bad stderr' : 'pre stdout');
      setCode(r.code);
    }
    // RDMA 網路卡的工具（GPU 伺服器）：mlnx_qos、cma_roce_tos、rdma、ib_write_bw、ECN 的 sysfs
    else if (RDMA_CMDS.has(c) || isEcnSysfs(line)) rdmaCmd(app, dev, c, args, sudo, line, print, () => ctx.commit(false));
    // bash 的 export、unset、env、printenv（ui/term-env.js）；訓練工作的 NCCL_IB_QPS_PER_CONNECTION 的 export / unset 在下面
    // alias / unalias（ui/term-env.js 的 aliasBuiltin）：引號照 bash 切
    else if (c === 'alias' || c === 'unalias') setCode(aliasBuiltin(bashOf(), c, shellWords(line, shVars()).slice(sudo ? 2 : 1), print));
    else if (c === 'env' || c === 'printenv' || ((c === 'export' || c === 'unset') && !(isEnvLine(dev, c, line) && /NCCL_/.test(line)))) {
      const words = shellWords(line, shVars(), c === 'export' ? { noSplit: true } : {}).slice(sudo ? 2 : 1);
      setCode(envBuiltin(bashOf(), c, words, { print, pwd: pwd(), overlay: { ...ncclEnv(dev), ...(cmdEnv || {}) } }));
    }
    // 訓練工作的環境變數（NCCL_IB_QPS_PER_CONNECTION）：export、unset、echo $NCCL_…
    else if (isEnvLine(dev, c, line)) envCmd(app, dev, c, args, line, print, () => ctx.commit(false));
    // BMC：這台用多少電、每個電源供應器的狀態
    else if (c === 'ipmitool') ipmiCmd(app, dev, args, sudo, print, linuxDate(deviceTime(st(), dev)));
    // 家目錄裡的檔案（scp / sftp / tftp 抓回來的、dd 做出來的）：ls、cat、head、tail、rm、mv、cp、md5sum、dd of=<家目錄裡的檔名>
    else if (xfer.isHome(c, args)) {
      const h = homeArgs();
      xfer.home(c, h.words, h.o);
    }
    // rpcinfo（rpcbind 1.2.6）、showmount（nfs-common 2.6.4）：ui/term-rpc.js，真的 ONC RPC 封包。沒裝的主機是 Ubuntu 的 command-not-found
    else if (RPC_CMDS.has(c.replace(/^(\/usr)?\/s?bin\//, '')) && (!c.includes('/') || (c.endsWith('rpcinfo') ? /^(\/usr)?\/s?bin\/rpcinfo$/ : /^(\/usr)?\/sbin\/showmount$/).test(c))) {
      const name = c.replace(/^.*\//, '');
      if (!rpcInstalled(dev)) {
        if (c.includes('/')) { print(`-bash: ${c}: No such file or directory`, 'bad stderr'); setCode(127); }
        else {
          print(`Command '${name}' not found, but can be installed with:`, 'warn');
          print(`sudo apt install ${rpcPkg(name)}`, 'warn');
          print(`  ↳ ${name} 在 ${rpcPkg(name)} 套件裡：NFS 的伺服器（nfs-kernel-server）與掛了 NFS 的用戶端才會裝。這台沒有 rpcbind，也沒有 RPC 的程式`, 'hint');
          setCode(127);
        }
      } else if ((await rpcCmd(name, sudo, line)) === 'aborted') return stop();
    }
    // NFS：mount、umount、df、nfsstat、cat /etc/fstab、dd（寫入測試）
    else if (isNfsLine(c, args)) nfsCmd(app, dev, c, args, sudo, line, print, () => ctx.commit(true));
    // ss（iproute2 6.1.0：ui/term-ss.js）
    else if (c === 'ss') ssCmd(sudo, line);
    // lsof 4.95.0（ui/term-lsof.js）：每個程式開著的檔案是 engine/procfd.js 組的（程式表與 ps、socket 與 ss 同一份）
    else if (c === 'lsof' || c === '/usr/bin/lsof' || c === '/bin/lsof') { if ((await lsofCmd(sudo, line, envOf(bashOf(), pwd(), cmdEnv))) === 'aborted') return stop(); }
    // nmap 7.94SVN（ui/term-nmap.js）：真的封包，照 nmap 的掃描引擎在模擬時鐘上送
    else if (c === 'nmap' || c === '/usr/bin/nmap' || c === '/bin/nmap') { if ((await nmapCmd(sudo, line, envOf(bashOf(), pwd(), cmdEnv))) === 'aborted') return stop(); }
    // iptables 1.8.10（nf_tables）的那一家：iptables、ip6tables、iptables-save、iptables-restore …（ui/term-iptables.js）
    else if (IPT_PROGS.has(c.replace(/^.*\//, '')) && (!c.includes('/') || /^(\/usr)?\/sbin\/[^/]+$/.test(c))) iptCmd(sudo, line);
    // nftables 1.0.9 的 nft（ui/term-nft.js）
    else if (c === 'nft' || /^(\/usr)?\/sbin\/nft$/.test(c)) nftCmd(sudo, line);
    // ufw 0.36.2（ui/term-ufw.js）：讀寫 /etc/ufw，規則交給 iptables-restore
    else if (c === 'ufw' || /^(\/usr)?\/sbin\/ufw$/.test(c)) ufwCmd(sudo, line);
    // procps-ng 4.0.4 的 ps、uptime、free、w 與 coreutils 9.4 的 who、users（ui/term-ps.js、ui/term-procps.js）
    else if (c === 'lsb_release' || c === 'hostnamectl') sysinfoCmd(c, sudo, line, envOf(bashOf(), pwd(), cmdEnv));
    // journalctl（systemd 255：ui/term-journal.js；紀錄是 engine/journal.js 算的）。到終端機的輸出交給 less（ui/term-pager.js）
    else if (c === 'journalctl') { if ((await journalCmd(sudo, line, envOf(bashOf(), pwd(), cmdEnv))) === 'aborted') return stop(); }
    else if (c === 'ps' || PROCPS_PROGS.has(c)) { if ((await procpsCmd(c, sudo, line, envOf(bashOf(), pwd(), cmdEnv))) === 'aborted') return stop(); }
    // TCP 的連線佇列：sysctl（SYN cookie）、dmesg、nstat
    // util-linux 2.39.3 的 dmesg（ui/term-dmesg.js）：這次開機核心寫的訊息；-H 交給 less、-w 一直等新的
    else if (c === 'dmesg' || c === '/usr/bin/dmesg' || c === '/bin/dmesg') { if ((await dmesgCmd(sudo, line, envOf(bashOf(), pwd(), cmdEnv))) === 'aborted') return stop(); }
    else if (isKernLine(c, args)) kernCmd(app, dev, c, args, sudo, line, print, () => ctx.commit(true));
    else if (isDnsxLine(c)) dnsxCmd(app, dev, c, args, sudo, line, print, () => ctx.commit(true));
    else if (c === 'ethtool') ethtool(args, sudo);
    else if (c === 'tcpdump') tcpdumpCmd(sudo, line, envOf(bashOf(), pwd(), cmdEnv), (pipeOf(app, dev.id) || {}).capturing);
    else if (c === 'resolvectl' || c === 'systemd-resolve') resolvectl(args, line);
    else if (c === 'dhcpcd' || c === '/usr/sbin/dhcpcd' || c === '/sbin/dhcpcd') { if ((await dhcpcdCmd(sudo, line)) === 'aborted') return stop(); }
    else if (c === 'dhclient') {
      // Ubuntu 24.04 沒有裝 ISC 的 dhclient（isc-dhcp-client 在 universe，ISC 2022 年停止維護）；預設裝的 DHCP 用戶端是 dhcpcd-base 10.0.6。
      // sudo 不會跑 command-not-found，只說找不到
      if (sudo) { print('sudo: dhclient: command not found', 'bad stderr'); setCode(1); }
      else { print("Command 'dhclient' not found, but can be installed with:", 'warn'); print('sudo apt install isc-dhcp-client', 'warn'); setCode(127); }
      print('  ↳ Ubuntu 24.04 預設沒有裝 ISC 的 dhclient（已經停止維護），裝的是 dhcpcd：重新要位址用 sudo dhcpcd -n eth0（-k 歸還），或 sudo nmcli connection up netplan-eth0', 'hint');
    }
    else if (c === 'update-ca-certificates' || (c === 'cp' && /corp-root-ca|ca-certificates/.test(line)) || (c === 'ls' && /ca-certificates|\/etc\/ssl\/certs/.test(line))) caCmd(c, args, sudo);
    else if (c === 'cat' && args.length === 1 && SYS_FILE.test(args[0]) && !/shadow$/.test(args[0])) sysFile(args[0]);
    else if (['cat', 'head', 'tail', 'less', 'more'].includes(c) && sysOnly(args)) {
      if (sudo && args.some((a) => /^\/etc\/g?shadow$/.test(a))) print(`  ↳ 這個模擬沒有 /etc/shadow、/etc/gshadow 的內容（真的電腦上 root 看得到每個帳號的密碼雜湊與期限；一般使用者 Permission denied）`, 'hint');
      filterAlone(line, cmdEnv);
    }
    else if (c === 'systemctl') {
      // 只有時間同步的服務：systemctl status | start | restart | stop systemd-timesyncd
      const unit = (args[1] || '').replace(/\.service$/, ''), off = !!(dev.clock && dev.clock.sync === false);
      if (unit !== 'systemd-timesyncd') print(`Unit ${args[1] || ''}.service could not be found.`, 'bad');
      else if (args[0] === 'status') {
        print(`${off ? '○' : '●'} systemd-timesyncd.service - Network Time Synchronization`, 'pre');
        print(`     Loaded: loaded (/usr/lib/systemd/system/systemd-timesyncd.service; ${off ? 'disabled' : 'enabled'}; preset: enabled)`, 'pre');
        print(`     Active: ${off ? 'inactive (dead)' : 'active (running)'}`, off ? 'warn' : 'ok');
      } else if (['start', 'restart', 'stop'].includes(args[0])) {
        if (!sudo) { print(`Failed to ${args[0]} systemd-timesyncd.service: Interactive authentication required.`, 'bad'); print('  ↳ 啟動或停止服務要 root 權限：前面加 sudo', 'hint'); }
        else { dev.clock = { ...(dev.clock || {}), sync: args[0] !== 'stop' }; ctx.commit(true); }
      } else print('用法：systemctl status systemd-timesyncd、sudo systemctl restart systemd-timesyncd', 'warn');
    }
    else if (c === 'ip') {
      // 參數照 bash 拿掉引號（ip a show label 'eth*'）
      linuxIp(shellWords(line, shVars()).slice(sudo ? 2 : 1), sudo, envOf(bashOf(), pwd(), cmdEnv));
    } else if (c === 'certbot') {
      // Let's Encrypt 的 certbot：certificates 看憑證、renew [--dry-run] 續約（HTTP-01：CA 要從網際網路連得到這台的 TCP 80）
      const d = app.state.devices[dev.id], a = d.web && d.web.acme;
      if (!sudo) { print('The following error was encountered:', 'bad'); print('[Errno 13] Permission denied: \'/var/log/letsencrypt/.certbot.lock\'', 'bad'); print('  ↳ certbot 要 root 權限：前面加 sudo', 'hint'); }
      else if (!a) print('No certificates found.', 'warn');
      else if (args[0] === 'certificates') {
        const cert = d.web.cert, left = cert ? certDaysLeft(app.state, cert) : -1;
        print('Found the following certs:', 'pre');
        print(`  Certificate Name: ${a.domain}`, 'pre');
        print(`    Domains: ${a.domain}`, 'pre');
        print(`    Expiry Date: ${cert ? fmtDate(cert.to) : '-'} (${left >= 0 ? 'VALID: ' + left + ' days' : 'INVALID: EXPIRED'})`, left >= 0 ? 'pre' : 'bad');
        print(`    Certificate Path: /etc/letsencrypt/live/${a.domain}/fullchain.pem`, 'pre');
      } else if (args[0] === 'renew') {
        const r = acmeRenew(app.state, d, transact, { dry: args.includes('--dry-run') });
        r.lines.forEach((l) => print(l, r.ok ? (/Congratulations/.test(l) ? 'ok' : 'pre') : /Detail|failed/.test(l) ? 'bad' : 'pre'));
        if (r.ok && !args.includes('--dry-run')) { ctx.commit(false); print('（新的憑證已經放好，nginx 由 deploy hook 重新載入）', 'hint'); }
      } else print('用法：sudo certbot certificates | sudo certbot renew [--dry-run]', 'warn');
    } else if (c === 'nmcli') {
      if ((await nmcli(args, sudo)) === 'aborted') return stop();
    } else if (c === 'iw') {
      iwCmd(app.state, dev, args, print);
    } else if (hasFc(dev) && fcHostCmd(app.state, dev, c, args, print)) {
      // FC：multipath -ll、lsblk、/sys/class/fc_host
    } else if (c === 'timedatectl') {
      const off = !!(dev.clock && dev.clock.sync === false), late = !off && !!hostSkew(st(), dev); // late：開著，可是沒有網路，還沒對到時
      if (args[0] === 'set-time') {
        // systemd-timedated：NTP 服務開著的時候不給手動改
        const w = shellWords(line, shVars()).slice(sudo ? 3 : 2), ms = parseHostTime(st(), dev, w.join(' '));
        if (!w.length) { print('Too few arguments.', 'bad'); setCode(1); }
        else if (ms == null) { print(`Failed to parse time specification '${w[0]}': Invalid argument`, 'bad'); setCode(1); print('  ↳ 格式：sudo timedatectl set-time "2026-01-05 09:10:00"（日期和時間要用引號包在一起）', 'hint'); }
        else if (!sudo) { print('Failed to set time: Interactive authentication required.', 'bad'); setCode(1); print('  ↳ 改系統的時間要 root 權限：前面加 sudo', 'hint'); }
        else if (!off) { print('Failed to set time: Automatic time synchronization is enabled', 'bad'); setCode(1); print('  ↳ 自動校時開著：要手動改，先 sudo timedatectl set-ntp false', 'hint'); }
        else { setHostTime(st(), dev, ms); ctx.commit(true); }
      } else if (args[0] === 'set-ntp') {
        if (!sudo) { print('Failed to set ntp: Interactive authentication required.', 'bad'); print('  ↳ 改系統的時間設定要 root 權限：前面加 sudo', 'hint'); }
        else { dev.clock = { ...(dev.clock || {}), sync: /^(true|yes|on|1)$/i.test(args[1] || '') }; ctx.commit(true); }
      } else if (args[0] === 'set-timezone') {
        // systemd 255：先檢查區域在不在 /usr/share/zoneinfo，一樣的就什麼都不做，要改才問權限（polkit）
        const z = args[1], cur = dev.tz || 'Asia/Taipei';
        if (args.length < 2) { print('Too few arguments.', 'bad'); setCode(1); }
        else if (args.length > 2) { print('Too many arguments.', 'bad'); setCode(1); }
        else if (!zoneValid(z)) { print(`Failed to set time zone: Invalid or not installed time zone '${z}'`, 'bad'); setCode(1); print('  ↳ 名稱要照 tzdata 的寫法（大小寫也要對）：Asia/Taipei、America/New_York、Europe/London、UTC。timedatectl list-timezones 列出全部', 'hint'); }
        else if (z === cur) { /* 已經是了 */ }
        else if (!sudo) { print('Failed to set time zone: Interactive authentication required.', 'bad'); setCode(1); print('  ↳ 改系統的時區要 root 權限：前面加 sudo', 'hint'); }
        else { dev.tz = z === 'Asia/Taipei' ? undefined : z; ctx.commit(true); print(`  ↳ /etc/localtime 現在指到 /usr/share/zoneinfo/${z}：date、ls -l 的時間都照這個時區印；時鐘本身（UTC）沒有變，ping -D、憑證的有效期間不受影響`, 'hint'); }
      } else if (args[0] === 'list-timezones') {
        zoneNames().forEach((x) => print(x, 'pre'));
      } else if (args[0] === 'timesync-status') {
        if (off) { print('Failed to query server: The name org.freedesktop.timesync1 was not provided by any .service files', 'bad'); print('  ↳ 時間同步的服務沒有在跑：sudo timedatectl set-ntp true', 'hint'); }
        else if (late) { ['       Server: n/a (ntp.ubuntu.com)', 'Poll interval: 0 (min: 32s; max 34min 8s)', ' Packet count: 0'].forEach((x) => print(x, 'pre')); print('  ↳ 還沒有收到任何回應：這台現在沒有網路', 'hint'); }
        else ['       Server: 185.125.190.56 (ntp.ubuntu.com)', 'Poll interval: 34min 8s (min: 32s; max 34min 8s)', '         Leap: normal', '      Version: 4', '      Stratum: 2', '    Precision: 1us (-25)', 'Root distance: 1.220ms (max: 5s)', '       Offset: +412us', '        Delay: 11.874ms', '       Jitter: 1.013ms'].forEach((x) => print(x, 'pre'));
      } else {
        // systemd 255 的 print_status_info：Local time 用系統的時區（不管 TZ 環境變數）；RTC time 這裡跟著系統的時鐘
        const t = deviceTime(st(), dev), z = hostZone(dev), U = { name: 'UTC', off: 0 };
        [`               Local time: ${strftime('%a %Y-%m-%d %H:%M:%S %Z', t.ms, z)}`, `           Universal time: ${strftime('%a %Y-%m-%d %H:%M:%S UTC', t.ms, U)}`, `                 RTC time: ${strftime('%a %Y-%m-%d %H:%M:%S', t.ms, U)}`,
          `                Time zone: ${zoneLine(dev.tz || 'Asia/Taipei', t.ms)}`, `System clock synchronized: ${off || late ? 'no' : 'yes'}`, `              NTP service: ${off ? 'inactive' : 'active'}`, '          RTC in local TZ: no'].forEach((x) => print(x, x.includes(': no') && off ? 'warn' : 'pre'));
        if (off) print('  ↳ NTP 沒有開，時間不會自動校正：sudo timedatectl set-ntp true', 'hint');
        if (late) print('  ↳ NTP 開著，可是這台現在沒有網路，對不了時。先關掉自動校時手動把時間改對（set-ntp false，再 set-time "2026-01-05 09:10:00"），連上網路之後再打開', 'hint');
      }
    } else if (c === 'snmpget' || c === 'snmpwalk' || c === 'snmpset') {
      snmpCmd(c, args, line);
    } else if (c === 'traceroute' || c === 'traceroute6') {
      traceCmd(c, args, line, sudo);
    } else if (PATH_CMDS.has(c)) {
      // tracepath（順便量路徑 MTU）、mtr（每一站的掉包率與時間）
      pathCmd(app, dev, c, args, line, print, { host: HOST, cols: cols() });
    } else if (c === 'ping' || c === 'ping6') {
      pingCmd(c, args, line, sudo);
    } else if (c === 'docker' && dev.docker) {
      dockerCmd(app, dev, args, print, () => ctx.commit(false));
    } else if (c === 'curl' && curlOpts(args).rest.some((x) => /^ftp:\/\//i.test(x))) {
      // curl ftp://…：和 ftp 指令同一套伺服器，輸出照 curl
      const co = curlOpts(args);
      if ((await xfer.ftpget.curl(co.rest, line, co, curlFail)) === false) return stop();
    } else if (c === 'wget') {
      // 參數照 bash 切（--header="Accept: text/html"、-U "Mozilla/5.0 …"）
      const ww = shellWords(line, shVars());
      if (ww[0] === 'sudo') ww.shift();
      if ((await xfer.ftpget.wget(ww.slice(1), line)) === false) return stop();
    } else if (c === 'curl' && isApiCurl(line) && /\/(restconf|dna)\b/.test(line)) {
      curlApi(app, dev, line.trim(), print);
      ctx.commit(false);
    } else if (c === 'netconf-console2' && ((dev.apps || []).includes('api') || dev.ansible)) {
      netconfCmd(app, dev, line.trim(), print);
      ctx.commit(false);
    } else if (c === 'git' && dev.git) {
      gitCmd(app, dev, line.trim(), print);
      ctx.commit(false);
    } else if (dev.git && (c === './backup.sh' || ((c === 'sh' || c === 'bash') && /^(\.\/)?backup\.sh$/.test(args[0] || '')))) {
      backupCmd(app, dev, print);
      ctx.commit(false);
    } else if (dev.git && c === 'backup.sh') {
      print('backup.sh: command not found', 'warn');
      print('  ↳ 目前目錄裡的程式要寫成 ./backup.sh（Linux 不會在目前目錄找指令）', 'hint');
    } else if (dev.git && ['ls', 'pwd', 'cat', 'less', 'more', 'head', 'tail'].includes(c) && gitFileCmd(dev, c, args, print)) {
      // 備份伺服器的工作目錄
    } else if (c === 'terraform' && dev.tf) {
      terraformCmd(app, dev, line.trim(), print);
      ctx.commit(false);
    } else if (dev.tf && ['ls', 'cat', 'less', 'more'].includes(c) && tfFileCmd(dev, c, args, print)) {
      // Terraform 控制主機上的檔案
    } else if (dev.py && ['python3', 'python', 'pip', 'pip3', 'ls', 'cat', 'less', 'more', 'head'].includes(c) && pyCmd(app, dev, c, args, print)) {
      ctx.commit(false); // python3 執行的腳本可能改了設備的設定
    } else if (c === 'ansible-playbook' && dev.ansible) {
      ansibleCmd(app, dev, line.trim(), print);
      ctx.commit(false);
    } else if (dev.ansible && ['ls', 'cat', 'less', 'more', 'ansible', 'ansible-galaxy'].includes(c) && fileCmd(dev, c, args, print)) {
      // 控制主機上的檔案
    } else if (c === 'telnet' && /^(https?:\/\/)?\[|^[0-9a-f]*:[0-9a-f:]*:/i.test(curlOpts(args).rest.find((x) => !x.startsWith('-')) || '')) {
      const co = curlOpts(args), pos = co.rest.filter((x) => !x.startsWith('-'));
      const url6 = pos[0] || '';
      const raw = url6.replace(/^https?:\/\//, '');
      const m6 = raw.match(/^\[([^\]]+)\](?::(\d+))?/);
      const addr = m6 ? m6[1] : raw.replace(/\/.*$/, '');
      let port = m6 && m6[2] ? +m6[2] : /^http:/.test(url6) ? 80 : 443;
      if (pos[1] && /^\d+$/.test(pos[1])) port = +pos[1];
      const d6 = parseIp6(addr);
      if (d6 == null) print('IPv6 位址的格式不正確（網址裡的 IPv6 位址要加中括號，例如 curl http://[2001:db8::10]/）', 'bad');
      else {
        // telnet 只看連不連得上；curl 還要把網頁抓回來（裝滿的資料區段：路徑 MTU 的問題到這一步才會出現）
        const spec = { proto: 'tcp', dport: port, ...(c === 'telnet' ? { bulk: false } : {}) };
        const first = transact6(st(), dev.id, d6, spec);
        app.showTrace(`${dev.name}> ${line}`, first.log, first.hops, first);
        if (c === 'telnet') print(`Trying ${fmtIp6(d6)}...`);
        const w = await waitConn(first, { v6: true, dst: d6, spec, title: `${dev.name}> ${line}`, ...(c === 'curl' ? { timeout: co.secs, by: co.by, opt: `curl --connect-timeout 3 ${url6}` } : {}) });
        if (w.aborted) return stop();
        const res = w.res;
        if (res.ok && c === 'telnet') { print(`Connected to ${fmtIp6(d6)}.`, 'ok'); print("Escape character is '^]'.", 'dim'); }
        else if (res.ok) print('HTTP/1.1 200 OK', 'ok');
        else if (res.phase === 'data') {
          // 連線建立了、要求也送出去了，但是伺服器回的大封包一直過不來：curl 就這樣等到逾時
          print('curl: (28) Operation timed out after 30001 milliseconds with 0 bytes received', 'bad');
          print('  ↳ TCP 連線有建立起來（SYN、SYN-ACK、ACK 都很小），卡住的是後面裝滿的資料封包', 'hint');
          print('  ↳ ' + res.reason, 'hint');
        } else {
          // 連不上的原因照 Linux 的 errno：對方回 RST 是 Connection refused；路上的路由器回了 ICMPv6 錯誤的話，
          // no route → Network is unreachable、address unreachable → No route to host、administratively prohibited → Permission denied；什麼都沒收到才是逾時
          if (c === 'curl') curlFail(res, w, { host: fmtIp6(d6), shown: fmtIp6(d6), port, v6: true, verbose: co.rest.some((x) => /^-[a-zA-Z]*v/.test(x) || x === '--verbose') });
          else {
            const u = res.unr;
            print(`telnet: Unable to connect to remote host: ${connErr6(res) || 'Connection timed out'}`, 'bad');
            if (u) print(`  ↳ ${fmtIp6(u.from)}（${st().devices[u.dev].name}）回了 ICMPv6 Destination Unreachable，所以馬上就知道連不上，不用等到逾時`, 'hint');
            print('  ↳ ' + (w.note || res.reason), 'hint');
          }
        }
      }
    } else if (c === 'curl') {
      // 參數照 bash 切（引號裡的空白是同一個字：-w "%{http_code} %{time_total}\n"、-H "Accept: text/html"）
      const cw = shellWords(line, shVars());
      if (cw[0] === 'sudo') cw.shift();
      if ((await webCurl(cw.slice(1))) === false) return stop();
    } else if (c === 'telnet') {
      let t = (args[0] || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      let port = /^http:/.test(args[0] || '') ? 80 : 443;
      const m = t.match(/^(.*):(\d+)$/);
      if (m) { t = m[1]; port = +m[2]; }
      if (args[1] && /^\d+$/.test(args[1])) port = +args[1];
      if (!t) print(`用法：${c} <IP 或網域>[:埠]`, 'warn');
      else {
        const r = resolve(t);
        if (!r.ok) { print(`telnet: could not resolve ${t}/${port}: ${gaiText(r)}`, 'bad'); print('  ↳ ' + r.reason, 'hint'); }
        else {
          const spec = { proto: 'tcp', dst: r.ip, dport: port };
          const first = transact(st(), dev.id, spec);
          app.showTrace(`${dev.name}> ${line}`, [...r.log, ...first.log], [...r.hops, ...first.hops], first);
          print(`Trying ${fmtIp(r.ip)}...`);
          const w = await waitConn(first, { spec, title: `${dev.name}> ${line}` });
          if (w.aborted) return stop();
          const res = w.res;
          if (res.ok) { print(`Connected to ${t}.`, 'ok'); print("Escape character is '^]'.", 'dim'); print('  ↳ TCP 三向交握完成：這個埠是通的（之後畫面一片空白是正常的）', 'hint'); }
          else if (wasReset(res)) { print(`Connected to ${t}.`, 'ok'); print("Escape character is '^]'.", 'dim'); print('Connection closed by foreign host.', 'bad'); print('  ↳ ' + RESET_NOTE + res.reason, 'hint'); }
          else { print(`telnet: Unable to connect to remote host: ${connErr4(res) || 'Connection timed out'}`, 'bad'); unrHint(res); print('  ↳ ' + (w.note || res.reason), 'hint'); }
        }
      }
    } else if (c === 'nc' || c === 'ncat' || c === 'netcat') {
      // -w <秒>：連線最多等這麼久（可以和別的選項黏在一起寫：-zvw 3、-w3）
      const wo = takeSecs(args, ['-w'], /^-[a-zA-Z]*w(\d+(?:\.\d+)?)?$/);
      const pos = wo.rest.filter((x) => !x.startsWith('-')), t = pos[0] || '', port = +pos[1];
      const svc = `[tcp/${SVC_NAME[port] || '*'}]`, wait = { timeout: wo.secs, by: `-w ${wo.secs}`, opt: `nc -zv -w 3 ${t} ${port}`, title: `${dev.name}> ${line}` };
      if (!t || !(port >= 1 && port <= 65535)) print('用法：nc -zv [-w 秒] <IP 或網域> <埠>（-z 只測連線、不送資料；-v 顯示結果；-w 最多等幾秒）', 'warn');
      else {
        // -4 / -6（可以黏著別的旗標：-zv6）；名稱的 IPv6（AAAA）與 IPv4（A）位址照 RFC 6724 排好，一個一個試
        let fam = 0;
        for (const x of wo.rest) if (/^-[a-zA-Z46]+$/.test(x)) for (const ch of x) if (ch === '4' || ch === '6') fam = +ch;
        const r = resolveAll(st(), dev.id, t, fam), named = parseIp(t) == null && parseIp6(t) == null;
        if (!r.ok) { print(`nc: getaddrinfo for host "${t}" port ${port}: ${gaiText(r)}`, 'bad'); print('  ↳ ' + r.reason, 'hint'); }
        else {
          for (let i = 0; i < r.addrs.length; i++) {
            const a = r.addrs[i], v6 = a.v6, last = i === r.addrs.length - 1;
            // 給的是名稱的時候，後面的括號裡是它解析出來的位址；給的就是位址的話不重複印
            const who = named ? `${t} (${addrText(a)})` : addrText(a);
            // IPv6 只做三向交握（-z 不送資料）
            const spec = v6 ? { proto: 'tcp', dport: port, bulk: false } : { proto: 'tcp', dst: a.ip, dport: port };
            const first = v6 ? transact6(st(), dev.id, a.ip, spec) : transact(st(), dev.id, spec);
            app.showTrace(`${dev.name}> ${line}`, [...(i ? [] : r.log), ...first.log], [...(i ? [] : r.hops), ...first.hops], first);
            const w = await waitConn(first, v6 ? { v6: true, dst: a.ip, spec, ...wait } : { spec, ...wait });
            if (w.aborted) return stop();
            const res = w.res;
            if (res.ok) { print(`Connection to ${who} ${port} port ${svc} succeeded!`, 'ok'); break; }
            if (connErrno(res, dev.id, v6) === 'reset') { print(`Connection to ${who} ${port} port ${svc} succeeded!`, 'ok'); print('  ↳ nc -z 只看三向交握有沒有完成，所以它說成功；但是真的要傳資料會失敗。' + RESET_NOTE + res.reason, 'hint'); break; }
            // 每一個連不上的位址都印一行（-w 的期限是每個位址各自算）
            if (w.timedOut === 'app') print(`nc: connect to ${who} port ${port} (tcp) timed out: Operation now in progress`, 'bad');
            else print(`nc: connect to ${who} port ${port} (tcp) failed: ${(v6 ? connErr6(res) : connErr4(res)) || 'Connection timed out'}`, 'bad');
            if (!last) { print('  ↳ ' + nextNote('nc', t, { v6, shown: addrText(a), w, reason: res.reason, r0: r }), 'hint'); continue; }
            unrHint(res, v6);
            print('  ↳ ' + (w.note || res.reason), 'hint');
          }
        }
      }
    } else if (c === 'iperf3' || c === 'iperf') {
      // iperf3 3.16：-c <伺服器> [-p 埠] [-t 秒] [-R] [-4 | -6] [--connect-timeout 毫秒]
      const io = takeSecs(args, ['--connect-timeout']);
      let host = '', port = IPERF_PORT, secs = 10, fam = 0, rev = false, server = false, bad = '';
      for (let k = 0; k < io.rest.length; k++) {
        const x = io.rest[k];
        if (x === '-c' || x === '--client') host = io.rest[++k] || '';
        else if (x === '-p' || x === '--port') { const p = +io.rest[++k]; if (!(Number.isInteger(p) && p >= 1 && p <= 65535)) bad ||= 'port number must be between 1 and 65535 inclusive'; else port = p; }
        else if (x === '-t' || x === '--time') { secs = parseInt(io.rest[++k], 10) || 0; if (secs > IPERF_MAX_TIME) bad ||= `test duration too long (maximum = ${IPERF_MAX_TIME} seconds)`; }
        else if (x === '-R' || x === '--reverse') rev = true;
        else if (x === '-4' || x === '--version4') fam = 4;
        else if (x === '-6' || x === '--version6') fam = 6;
        else if (x === '-s' || x === '--server') server = true;
      }
      if (!host && !server && !bad) bad = 'must either be a client (-c) or server (-s)';
      if (bad) {
        print(`iperf3: parameter error - ${bad}`, 'bad');
        print('');
        print('Usage: iperf3 [-s|-c host] [options]', 'pre');
        print('       iperf3 [-h|--help] [-v|--version]', 'pre');
        if (!host && !server) print('  ↳ 用法：iperf3 -c <伺服器的 IP 或名稱> [-t 秒數] [-R] [-4 | -6]（-c 不能省略）', 'hint');
      } else if (server && !host) {
        print('  ↳ 模擬裡每台主機都已經在跑 iperf3 -s（聽 TCP 5201）：直接到另一台打 iperf3 -c <這台的位址> 就可以測', 'hint');
      } else if (secs < 1) {
        print('  ↳ -t 0 是一直跑到按 Ctrl+C 為止：模擬裡請給秒數（-t 30）', 'hint');
      } else {
        // 名稱：A 與 AAAA 都問（-4 / -6 只問那一種），但 iperf3 只連第一個位址（net.c 的 netdial 不會換下一個）
        const r = resolveAll(st(), dev.id, host, fam);
        if (!r.ok) {
          print(`iperf3: error - unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: ${gaiText(r)}`, 'bad');
          print('  ↳ ' + r.reason, 'hint');
        } else {
          const addr = r.addrs[0], v6 = addr.v6, at = addrText(addr);
          const spec = v6 ? { proto: 'tcp', dport: port } : { proto: 'tcp', dst: addr.ip, dport: port };
          const first = v6 ? transact6(st(), dev.id, addr.ip, spec) : transact(st(), dev.id, spec);
          app.showTrace(`${dev.name}> ${line}`, [...r.log, ...first.log], [...r.hops, ...first.hops], first);
          const w = await waitConn(first, { ...(v6 ? { v6: true, dst: addr.ip } : {}), spec, timeout: io.secs / 1000, by: `--connect-timeout ${io.secs}`, title: `${dev.name}> ${line}`, onAbort: [{ t: 'iperf3: interrupt - the client has terminated', c: 'bad' }] });
          if (w.aborted) return stop();
          const res = w.res;
          const others = r.addrs.length > 1 ? `  ↳ ${host} 還有 ${r.addrs.slice(1).map(addrText).join('、')}，但 iperf3 只連 getaddrinfo 給的第一個位址（${at}），失敗了不會換下一個：加 ${v6 ? '-4' : '-6'} 指定用另一種` : '';
          if (!res.ok && connErrno(res, dev.id, v6) === 'reset') { print('iperf3: error - unable to receive control message - port may not be available, the other side may have stopped running, etc.: Connection reset by peer', 'bad'); print('  ↳ ' + RESET_NOTE + res.reason, 'hint'); }
          else if (!res.ok) {
            print(`iperf3: error - unable to connect to server - server may have stopped running or use a different port, firewall issue, etc.: ${(v6 ? connErr6(res) : connErr4(res)) || 'Connection timed out'}`, 'bad');
            unrHint(res, v6);
            if (port !== IPERF_PORT && /refused/.test((v6 ? connErr6(res) : connErr4(res)) || '')) print(`  ↳ iperf3 -s 預設聽 ${IPERF_PORT} 埠：-p ${port} 那裡沒有伺服器`, 'hint');
            else print('  ↳ ' + (w.note || res.reason), 'hint');
            if (others) print(others, 'hint');
          } else {
            const m = throughput(st(), res.hops, res.mss, rev, res.utm);
            const retr = Math.round((m.retr * secs) / 10); // throughput 的重送次數是 10 秒的量
            const rtt = rttSamples(st(), res, 1, 1514)[0];
            const rep = iperfReport({ mbps: m.mbps, retr, secs, rev, rttMs: rtt, mss: res.mss });
            const me = v6 ? fmtIp6(res.srcIp) : fmtIp(res.srcIp), sport = res.sport ?? 40000 + (Number(BigInt.asUintN(16, BigInt(res.srcIp || 0))) % 20000);
            print(`Connecting to host ${host}, port ${port}`);
            if (rev) print(`Reverse mode, remote host ${host} is sending`);
            print(`[  5] local ${me} port ${sport} connected to ${at} port ${port}`, 'pre');
            for (const l of rep.lines) print(l.t, l.c);
            print(`  ↳ 最慢的一段：${m.where}`, retr ? 'hint' : 'dim');
            onBulk(st(), res.hops, m.mbps, secs, retr); // 這段時間實際送了多少資料：計數器跟著增加
            app.tick(secs); // 測試本身跑了這麼久
          }
        }
      }
    } else if (xfer.isOutside(c, args)) {
      // 家目錄、/tmp 以外的路徑（cat /etc/passwd、ls /var/log、rm /etc/hosts）：讀的說沒有模擬，寫的是一般使用者的 Permission denied
      const h = homeArgs();
      xfer.outside(c, h.words, sudo, h.o);
    } else if ((c === 'ls' || c === 'pwd') && !dev.git && !dev.tf && !dev.ansible) {
      print(c === 'pwd' ? `/home/${USER}` : 'Desktop  Documents  Downloads  corp-root-ca.crt', 'pre');
    } else if (c) print(`${cmd}: command not found（輸入 help 查看可用指令）`, 'warn');
    // 自動化的控制主機：ls 列的是它的工作目錄，傳回來放在家目錄裡的檔案另外補一行
    if (c === 'ls' && !args.some((a) => !a.startsWith('-')) && (dev.git || dev.tf || dev.ansible || dev.py) && xfer.names().length) print(xfer.names().join('  '), 'pre');
    draw();
  };

  /**
   * NetworkManager 的 nmcli：nmcli con mod 只改連線設定檔，nmcli con up 才套用到網卡（NM 的連線設定 = 網卡上的 i.nm，還沒套用的）
   * ipv4.addresses 沒寫 /長度 就是 /32（閘道會不在同一個網段）
   */
  async function nmcli(argv, su) {
    const maskLen = (m) => parseMask(m || '') ?? 0;
    /** NetworkManager 要不到位址的那段期間：現在在等第幾次、封鎖還要多久（engine/netman.js） */
    const nmTell = (i, nv) => {
      const left = (t) => fmtDur(Math.max(1, Math.round(t - app.state.clock)));
      if (nv.kind === 'try') print(`  ↳ ${i.id}：NetworkManager 在等 DHCP（每次最多 45 秒，這是這一輪的第 ${nv.tries} 次，四次都失敗會暫停自動連線 5 分鐘）`, 'hint');
      else if (nv.kind === 'block') print(`  ↳ ${i.id}：四次都要不到位址，NetworkManager 暫停自動連線，再 ${left(nv.until)}後才重試（馬上重試：sudo nmcli connection up ${nmConName(i) || i.id}）`, 'hint');
      else if (nv.kind === 'v6') print(`  ↳ ${i.id}：IPv6 有位址，連線照樣是 connected（ipv4.may-fail 預設 yes）；DHCPv4 還在背景每隔一段時間送 DISCOVER`, 'hint');
    };
    const st = app.state, d = st.devices[dev.id];
    const nics = d.ifaces.filter((i) => i.bind.t === 'port' || i.bind.t === 'wlan');
    // 有連線設定檔的網卡（沒有設 SSID 的 Wi-Fi 沒有）；打網卡名稱也認得（PLAN 定的：真的 nmcli 只認連線名稱、UUID）
    const cons = nics.filter((i) => nmConName(i));
    /**
     * 照模擬時鐘等 nmcli connection up 的這一次啟用（engine/netman.js 的時間表）：
     * 拿到租約（本來就拿得到的也要 DHCP 的 DORA 那一秒）或 IPv6 設定好（ipv4.may-fail）是 ok；這一次的 DHCP 逾時是 fail；等的時候拔線是 carrier；Ctrl+C 是 aborted。
     * 最多等 1 秒就再看一次（中間可能有人修好 DHCP、拔掉線）
     */
    const nmWait = async (i, t0) => {
      const ck = d.id + '/' + i.id, onAbort = [{ t: 'Error: nmcli terminated by signal Interrupt (2)', c: 'bad stderr' }];
      let n0 = null;
      for (let k = 0; k < 1000; k++) {
        const S = app.state, D = S.devices[d.id], I = D && D.ifaces.find((x) => x.id === i.id);
        if (!I) return 'fail';
        const now = S.clock || 0, r = nmCur(S, D, I), air = I.bind.t === 'wlan' && !I.rt.link, late = t0 + NM_LEAD + NM_DHCP_TIMEOUT;
        if (!I.rt.link && !air) return 'carrier';
        let next;
        if (air) {
          // Wi-Fi 等位址的時候斷線：沒有 carrier 這回事，DHCP 照樣等到逾時（中間連回來就接著等）
          if (now >= late - 1e-6) return 'fail';
          next = late;
        } else if (!r) {
          // 有位址了：照 DHCP 交易的時間（beginning transaction 之後 1 毫秒送 DISCOVER，再 DORA）才算連好
          const done = t0 + NM_LEAD + 0.001 + NM_DORA;
          if (now >= done - 1e-6) return I.rt.ip != null ? 'ok' : 'fail';
          next = done;
        } else {
          const ph = nmPhase(r, now);
          if (n0 == null) n0 = ph.n;
          if (ph.kind === 'v6') return 'ok';
          if (ph.kind !== 'try' || ph.n !== n0) return 'fail';
          const grant = r.fix != null ? nmGrant(r, ck) : Infinity, v6 = r.v6at != null ? Math.max(ph.b + NM_V6, r.v6at) : Infinity;
          next = Math.min(ph.f + 1e-4, grant + 1e-4, v6 + 1e-4);
        }
        if ((await sleepSim(Math.max(0.001, Math.min(1, next - now)), onAbort, 130)).aborted) return 'aborted';
      }
      return 'fail';
    };
    /**
     * Wi-Fi 先等 wpa_supplicant 連上基地台（掃描、驗證、關聯、四向交握）：{ t（連上的時刻） }、{ miss（沒有連上的原因） } 或 { aborted }。
     * 等的時候基地台回來、密碼改對了就連得上
     */
    const NM_TOLD = 0.012; // 失敗之後 NetworkManager 改完狀態（也寫完 journal），nmcli 才知道
    const nmAssoc = async (i, t0) => {
      const onAbort = [{ t: 'Error: nmcli terminated by signal Interrupt (2)', c: 'bad stderr' }];
      for (let k = 0; k < 1000; k++) {
        const S = app.state, I = ((S.devices[d.id] || {}).ifaces || []).find((x) => x.id === i.id), now = S.clock || 0;
        if (!I) return { miss: 'ssid' };
        const lim = t0 + (I.rt.link ? WIFI_SCAN + WIFI_JOIN : wifiFailAfter(I.rt.miss));
        if (now >= lim - 1e-6) return I.rt.link ? { t: now } : { miss: I.rt.miss || 'ssid', note: I.rt.note };
        if ((await sleepSim(Math.max(0.001, Math.min(1, lim - now)), onAbort, 130)).aborted) return { aborted: true };
      }
      return { miss: 'ssid' };
    };
    const conOf = (name) => cons.find((i) => nmConName(i) === name || nmConUuid(d, i) === name) || cons.find((i) => i.label === name || i.id === name);
    // 真的 nmcli 找不到：connection show 是 `Error: <名稱> - no such connection profile.`，modify / up 是 get_connection 的 `Error: unknown connection '<名稱>'.`（結束狀態 10）
    const byIf = (name, i, show) => { if (i && nmConName(i) !== name && nmConUuid(d, i) !== name) print(`  ↳ ${i.id} 的連線叫 ${nmConName(i)}（netplan 產生的）：真的 nmcli 要打連線的名稱，打 ${name} 是 ${show ? `Error: ${name} - no such connection profile.` : `Error: unknown connection '${name}'.`}；模擬照樣認得`, 'hint'); };
    const prof = (i) => (i.nm ||= { method: i.mode === 'dhcp' ? 'auto' : 'manual', addresses: i.ip && i.mask ? `${i.ip}/${maskLen(i.mask)}` : '', gateway: i.gateway || '', dns: i.dns || '' });
    /** 把連線設定檔的內容套用到網卡（connection up、device reapply） */
    const nmApply = (i) => {
      const p = prof(i);
      if (p.method === 'auto') { if (i.mode === 'dhcp') nmUp(st, d, i); Object.assign(i, { mode: 'dhcp' }); }
      else { const [ip, len] = p.addresses.split('/'); Object.assign(i, { mode: 'static', ip, mask: fmtIp(maskOf(+len)), gateway: p.gateway || '', dns: p.dns || '' }); }
    };
    const [obj = '', verb = '', ...rest] = argv;
    const isObj = (x, full) => x && full.startsWith(x);
    // 每張網卡在 nmcli 眼裡的樣子：狀態、有沒有連線 (active connection)
    const nmDev = (i) => {
      const nv = i.rt.link ? nmView(st, d, i) : null;
      // 沒有連上的 Wi-Fi 是 disconnected：只有無線電關著才是 unavailable（nm-device-wifi.c 的 is_available）
      const state = !i.rt.link ? (i.bind.t === 'wlan' && i.rt.miss !== 'off' ? 'disconnected' : 'unavailable') : nv ? nv.text : (i.rt.ip != null && i.rt.src !== 'apipa') || i.released ? 'connected' : 'connecting (getting IP configuration)';
      return { i, nv, state, code: { unavailable: 20, disconnected: 30, connected: 100 }[state] ?? 70, ac: !!i.rt.link && (!nv || nv.active) };
    };
    // nmcli 1.46 的 nmc_get_devices_sorted（devices.c 的 compare_devices 與 connections.c 的 nmc_active_connection_cmp）：
    // 先比連線 —— 沒有連線的排最後；有的照連線的狀態：自己啟用的 activated 9 > activating 8 > 外部的（lo）activated 4；
    // 一樣的再比持有 IPv4 預設路由的、IPv6 預設路由的、位址多的。再比裝置的狀態（數字大的在前）、類型的字、介面名稱
    const nmSorted = () => {
      const xs = nics.map(nmDev), metric = (x) => (x.i.bind.t === 'wlan' ? 600 : 100);
      const best = (ok) => xs.filter(ok).sort((a, b) => metric(a) - metric(b))[0];
      const d4 = best((x) => x.ac && x.state === 'connected' && x.i.rt.ip != null && x.i.rt.src !== 'apipa' && x.i.rt.gw != null);
      const d6 = best((x) => x.ac && x.state === 'connected' && x.i.rt.v6 && x.i.rt.v6.gw != null);
      for (const x of xs) {
        const v6 = x.i.rt.v6;
        x.type = x.i.bind.t === 'wlan' ? 'wifi' : 'ethernet'; x.name = x.i.id;
        x.ord = !x.ac ? -10 : x.state === 'connected' ? 9 : 8;
        x.def4 = x === d4; x.def6 = x === d6;
        x.addrs = (x.i.rt.ip != null && x.i.rt.src !== 'apipa' ? 1 : 0) + (v6 && v6.ll != null ? addrs6(v6).length + 1 : 0);
      }
      xs.push({ lo: true, name: 'lo', type: 'loopback', state: 'connected (externally)', code: 100, ac: true, ord: 4, def4: false, def6: false, addrs: 2 });
      const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
      return xs.sort((a, b) => b.ord - a.ord || (a.ord === -10 ? 0 : (b.def4 - a.def4) || (b.def6 - a.def6) || (b.addrs - a.addrs)) || b.code - a.code || cmpStr(a.type, b.type) || cmpStr(a.name, b.name));
    };
    if (isObj(obj, 'device') && verb && isObj(verb, 'show')) {
      const one = rest[0] && conOf(rest[0]);
      if (rest[0] && !one) { print(`Error: Device '${rest[0]}' not found.`, 'bad'); return; }
      const kv = (k, v) => print(`${(k + ':').padEnd(40)}${v}`, 'pre');
      (one ? [one] : nmSorted().filter((x) => !x.lo).map((x) => x.i)).forEach((i, n) => {
        const rt = i.rt || {}, v6 = rt.v6 && rt.v6.ll != null ? rt.v6 : null, up = !!rt.link, nv = up ? nmView(st, d, i) : null;
        if (n) print('');
        kv('GENERAL.DEVICE', i.id);
        kv('GENERAL.TYPE', i.bind.t === 'wlan' ? 'wifi' : 'ethernet');
        kv('GENERAL.HWADDR', String(rt.mac || '').toUpperCase());
        kv('GENERAL.MTU', String(ipMtu(st, d, i)));
        kv('GENERAL.STATE', !up ? (i.bind.t === 'wlan' && rt.miss !== 'off' ? '30 (disconnected)' : '20 (unavailable)') : nv ? `${nv.code} (${nv.text})` : (rt.ip != null && rt.src !== 'apipa') || i.released ? '100 (connected)' : '70 (connecting (getting IP configuration))');
        kv('GENERAL.CONNECTION', up && (!nv || nv.active) && nmConName(i) ? nmConName(i) : '--');
        if (i.bind.t !== 'wlan') kv('WIRED-PROPERTIES.CARRIER', up ? 'on' : 'off');
        if (rt.ip != null) kv('IP4.ADDRESS[1]', `${fmtIp(rt.ip)}/${rt.bits}`);
        kv('IP4.GATEWAY', rt.gw != null ? fmtIp(rt.gw) : '--');
        (rt.dns || []).forEach((x, k) => kv(`IP4.DNS[${k + 1}]`, fmtIp(x)));
        if (rt.src === 'dhcp') {
          const sd = st.devices[rt.server], near = sd && (sd.ifaces.find((x) => x.rt && x.rt.ip != null && x.rt.bits && sameNet(x.rt.ip, rt.ip, x.rt.bits)) || sd.ifaces.find((x) => x.rt && x.rt.ip != null));
          if (near) kv('DHCP4.OPTION[1]', `dhcp_server_identifier = ${fmtIp(near.rt.ip)}`);
          if (rt.exp != null) kv('DHCP4.OPTION[2]', `dhcp_lease_time_left = ${Math.max(0, Math.ceil(rt.exp - st.clock))}`);
          kv('DHCP4.OPTION[3]', `ip_address = ${fmtIp(rt.ip)}`);
        }
        if (v6) {
          [...addrs6(v6).map((a) => `${fmtIp6(a.ip)}/${a.bits}`), `${fmtIp6(v6.ll)}/64`].forEach((x, k) => kv(`IP6.ADDRESS[${k + 1}]`, x));
          kv('IP6.GATEWAY', v6.gw != null ? fmtIp6(v6.gw) : '--');
          (v6.dns || []).forEach((x, k) => kv(`IP6.DNS[${k + 1}]`, fmtIp6(x)));
          if (v6.dhcp && v6.dhcp.ok) { kv('DHCP6.OPTION[1]', `dhcp6_client_id = ${duidOf(i)}`); kv('DHCP6.OPTION[2]', `iaid = ${iaidOf(i)}`); }
        }
        if (rt.src === 'apipa') print(`  ↳ ${i.id} 向 DHCP 要不到位址，只有 dhcpcd 的 IPv4LL 位址 169.254.x.x（NetworkManager 自己不會用）${rt.note ? '：' + rt.note : ''}`, 'hint');
        else if (up && rt.ip == null && rt.note) print(`  ↳ ${i.id} 沒有 IPv4 位址：${rt.note}${nv && nv.grant != null && nv.grant > st.clock ? `（再 ${fmtDur(Math.max(1, Math.round(nv.grant - st.clock)))}）` : ''}`, 'hint');
        if (nv) nmTell(i, nv);
        if (rt.held) print(`  ↳ ${i.id} 目前連不到 DHCP 伺服器，先繼續用還沒到期的租約`, 'hint');
      });
      return;
    }
    if (isObj(obj, 'device') && verb && isObj(verb, 'reapply')) {
      // nmcli device reapply：不重新啟用連線，把設定檔現在的內容直接套用到網卡（man nmcli）
      const i = rest[0] && nics.find((x) => x.id === rest[0]);
      if (!rest[0]) { print('Error: No interface specified.', 'bad stderr'); setCode(2); return; }
      if (!i) { print(`Error: Device '${rest[0]}' not found.`, 'bad stderr'); setCode(10); return; }
      if (!su) { print(`Error: Reapplying connection to device '${i.id}' failed: Not authorized to reapply configuration to device.`, 'bad stderr'); print('  ↳ 改網路設定要 root 權限：前面加 sudo', 'hint'); setCode(4); return; }
      if (!i.rt.link) { print(`Error: Reapplying connection to device '${i.id}' failed: Device is not activated.`, 'bad stderr'); setCode(4); return; }
      nmApply(i);
      ctx.commit(false);
      print(`Connection successfully reapplied to device '${i.id}'.`, 'ok');
      setCode(0);
      return;
    }
    if (isObj(obj, 'device') && verb && !isObj(verb, 'status')) {
      const real = ['set', 'connect', 'up', 'down', 'disconnect', 'modify', 'delete', 'monitor', 'wifi', 'lldp', 'checkpoint'].find((x) => x.startsWith(verb));
      if (real) print(`（這個模擬沒有 nmcli device ${real}：改 IP 用 sudo nmcli connection modify <名稱> …，再 sudo nmcli connection up <名稱> 或 sudo nmcli device reapply <介面>）`, 'warn');
      else { print(`Error: argument '${verb}' not understood. Try passing --help instead.`, 'bad stderr'); setCode(2); }
      return;
    }
    if (isObj(obj, 'device')) {
      const sorted = nmSorted(), rows = sorted.map((x) => [x.name, x.type, x.state, x.ac ? (x.lo ? 'lo' : nmConName(x.i) || '--') : '--']);
      const all = [['DEVICE', 'TYPE', 'STATE', 'CONNECTION'], ...rows], w = [0, 1, 2].map((k) => Math.max(...all.map((r) => r[k].length)) + 2);
      for (const r of all) print(r.slice(0, 3).map((x, k) => x.padEnd(w[k])).join('') + r[3], 'pre');
      for (const x of sorted) if (x.nv) nmTell(x.i, x.nv);
      return;
    }
    if (!isObj(obj, 'connection')) { print('用法：nmcli device status | nmcli device show [介面] | nmcli connection show [名稱] | sudo nmcli connection modify <名稱> ipv4.method manual ipv4.addresses <IP/長度> ipv4.gateway <閘道> ipv4.dns <DNS> | sudo nmcli connection up <名稱>', 'warn'); return; }
    if (!verb || isObj(verb, 'show')) {
      const i = rest[0] && conOf(rest[0]);
      if (rest[0] && !i) { print(`Error: ${rest[0]} - no such connection profile.`, 'bad'); return; }
      if (!i) {
        // nmcli 照內容算欄寬：最長的名稱加兩格
        const w = Math.max(4, ...cons.map((x) => nmConName(x).length)) + 2;
        print(`${'NAME'.padEnd(w)}UUID                                  TYPE      DEVICE`, 'pre');
        for (const x of cons) { const nv = x.rt.link ? nmView(st, d, x) : null; print(`${nmConName(x).padEnd(w)}${nmConUuid(d, x).padEnd(38)}${(x.bind.t === 'wlan' ? 'wifi' : 'ethernet').padEnd(10)}${x.rt.link && (!nv || nv.active) ? x.id : '--'}`, 'pre'); }
        return;
      }
      const p = prof(i);
      print(`connection.id:                          ${nmConName(i)}`, 'pre');
      print(`connection.uuid:                        ${nmConUuid(d, i)}`, 'pre');
      print(`ipv4.method:                            ${p.method}`, 'pre');
      print(`ipv4.addresses:                         ${p.addresses || '--'}`, 'pre');
      print(`ipv4.gateway:                           ${p.gateway || '--'}`, 'pre');
      print(`ipv4.dns:                               ${p.dns || '--'}`, 'pre');
      if (i.rt.ip != null) { print(`IP4.ADDRESS[1]:                         ${fmtIp(i.rt.ip)}/${i.rt.bits}`, 'pre'); print(`IP4.GATEWAY:                            ${i.rt.gw != null ? fmtIp(i.rt.gw) : '--'}`, 'pre'); }
      const pend = (p.method === 'manual') !== (i.mode === 'static') || (p.method === 'manual' && (p.addresses !== `${i.ip}/${maskLen(i.mask)}` || (p.gateway || '') !== (i.gateway || '')));
      if (pend) print('  ↳ 設定檔改過，還沒套用到網卡：sudo nmcli connection up ' + nmConName(i), 'hint');
      byIf(rest[0], i, true);
      return;
    }
    if (isObj(verb, 'modify')) {
      const i = conOf(rest[0] || '');
      if (!i) { print(`Error: unknown connection '${rest[0] || ''}'.`, 'bad'); return; }
      if (!su) { print('Error: Failed to modify connection \'' + nmConName(i) + '\': Insufficient privileges', 'bad'); print('  ↳ 改網路設定要 root 權限：前面加 sudo', 'hint'); return; }
      const p = { ...prof(i) }, kv = rest.slice(1);
      if (!kv.length || kv.length % 2) { print('Error: <setting>.<property> argument is missing.', 'bad'); return; }
      for (let k = 0; k < kv.length; k += 2) {
        const key = kv[k].replace(/^\+/, ''), v = kv[k + 1];
        if (key === 'ipv4.method') { if (!['auto', 'manual'].includes(v)) { print(`Error: failed to modify ipv4.method: '${v}' not among [auto, manual, link-local, shared, disabled].`, 'bad'); return; } p.method = v; }
        else if (key === 'ipv4.addresses') { const [ip, len] = v.split('/'); if (parseIp(ip) == null || (len != null && !(+len >= 0 && +len <= 32))) { print(`Error: failed to modify ipv4.addresses: invalid IP address: '${v}'.`, 'bad'); return; } p.addresses = len == null ? ip + '/32' : v; }
        else if (key === 'ipv4.gateway') { if (v !== '' && parseIp(v) == null) { print(`Error: failed to modify ipv4.gateway: invalid IP address '${v}'.`, 'bad'); return; } p.gateway = v; }
        else if (key === 'ipv4.dns') p.dns = v;
        else { print(`Error: invalid or not allowed setting '${key}'.`, 'bad'); return; }
      }
      if (p.method === 'manual' && !p.addresses) { print(`Error: Failed to modify connection '${nmConName(i)}': ipv4.addresses: this property cannot be empty for 'method=manual'`, 'bad'); return; }
      i.nm = p;
      if (/\/32$/.test(p.addresses) && !kv.some((x) => /\/\d+$/.test(x))) print('  ↳ ipv4.addresses 沒寫 /長度，NetworkManager 當成 /32（只有自己一個位址，閘道會不在同一個網段）', 'hint');
      print('  ↳ 只改了連線設定檔：要 sudo nmcli connection up ' + nmConName(i) + ' 才會套用到網卡', 'hint');
      byIf(rest[0], i);
      ctx.commit(false);
      return;
    }
    if (isObj(verb, 'up')) {
      // NetworkManager 1.46 的 nmcli connection up（connections.c）：等到這一次啟用有結果才回來（預設 --wait 90 秒；預設的輸出不是 pretty，等的時候什麼都不印）。
      // 錯誤印在 stderr；結束狀態：找不到連線 10、啟用失敗 4、Ctrl+C 130（nmcli 自己接住 SIGINT）
      const i = conOf(rest[0] || '');
      if (!i) { print(`Error: unknown connection '${rest[0] || ''}'.`, 'bad stderr'); setCode(10); return; }
      // polkit 的 network-control：不是 root 是 nm-active-connection.c 的 Not authorized to control networking.
      if (!su) { print('Error: Connection activation failed: Not authorized to control networking.', 'bad stderr'); print('  ↳ 啟用連線要 root 權限：前面加 sudo', 'hint'); setCode(4); return; }
      const p = prof(i);
      // DHCP（ipv4.method auto、ipv6.method auto）的連線要 carrier：沒有接線的網卡不能啟用（nm-device.c 的 check_connection_available），馬上失敗、沒有 Hint
      const air = i.bind.t === 'wlan';
      if (air && i.rt.miss === 'off') {
        print(`Error: Connection activation failed: No suitable device found for this connection (device ${i.id} not available because device is not available).`, 'bad stderr');
        print(`  ↳ ${i.rt.note}`, 'hint');
        byIf(rest[0], i);
        setCode(4); return;
      }
      if (p.method === 'auto' && !air && !i.rt.link) {
        print(`Error: Connection activation failed: No suitable device found for this connection (device ${i.id} not available because device has no carrier).`, 'bad stderr');
        print(`  ↳ ${i.id} 沒有接線（no carrier）：自動取得位址的連線要網卡接上線才能啟用`, 'hint');
        byIf(rest[0], i);
        setCode(4); return;
      }
      const t0 = st.clock || 0, hintLine = `Hint: use 'journalctl -xe NM_CONNECTION=${nmConUuid(d, i)} + NM_DEVICE=${i.id}' to get more details.`;
      const wasOff = air && !i.rt.link;
      if (wasOff) nmWifiStart(st, d, i);
      nmApply(i);
      ctx.commit(false);
      const live = () => app.state.devices[d.id].ifaces.find((x) => x.id === i.id) || i;
      // 沒有連上的 Wi-Fi：這一次啟用的結果記下來，journal 印得出來
      const wEnd = (x) => { if (wasOff) nmWifiEnd(app.state, d, i, x); };
      let t1 = t0;
      if (air) {
        const a = await nmAssoc(i, t0);
        // Ctrl+C 只結束 nmcli，NetworkManager 照樣做完
        if (a.aborted) { if (live().rt.link) wEnd({ ok: t0 + WIFI_SCAN + WIFI_JOIN, miss: null, f: null }); return 'aborted'; }
        if (a.miss) {
          wEnd({ miss: a.miss, f: app.state.clock });
          await sleepSim(NM_TOLD);
          const secret = { psk: '802-11-wireless-security.psk', eap: '802-1x.identity' }[a.miss];
          if (secret) {
            print(`Passwords or encryption keys are required to access the wireless network '${i.wifi.ssid}'.`);
            print(`Warning: password for '${secret}' not given in 'passwd-file' and nmcli cannot ask without '--ask' option.`, 'bad stderr');
          }
          print(`Error: Connection activation failed: ${secret ? 'Secrets were required, but not provided' : a.miss === 'wep' ? 'IP configuration could not be reserved (no available address, timeout, etc.)' : 'The Wi-Fi network could not be found'}`, 'bad stderr');
          print(hintLine, 'bad stderr');
          print(`  ↳ ${a.note || '沒有連上基地台'}${{
            psk: '。四向交握對不起來，基地台斷線，NetworkManager 要新的密碼（真的可以用 nmcli --ask 重新輸入；遊戲裡到「網路設定」改）',
            sae: '。WPA3 在驗證的階段 (SAE) 就檢查密碼，NetworkManager 1.46 分不出是密碼錯，25 秒後說的是找不到網路',
            wep: '。WEP 沒有檢查密碼這一步，照樣連得上，只是資料解不開，DHCP 等到逾時',
            eap: '。NetworkManager 等了 25 秒還沒有通過 802.1X，當作帳號或密碼不對',
          }[a.miss] || '。NetworkManager 最多等 25 秒，還沒有連上基地台就放棄'}`, 'hint');
          byIf(rest[0], i);
          setCode(4); return;
        }
        t1 = a.t;
        wEnd({ ok: t1, miss: null, f: null, ...(p.method === 'auto' ? {} : { fixed: true }) });
      }
      if (p.method === 'auto') {
        const res = await nmWait(i, t1);
        if (res === 'aborted') return 'aborted';
        if (res !== 'ok') {
          const I = live();
          wEnd({ miss: 'dhcp', f: app.state.clock });
          await sleepSim(NM_TOLD);
          if (res === 'carrier') print('Error: Connection activation failed: Carrier/link changed', 'bad stderr');
          else print('Error: Connection activation failed: IP configuration could not be reserved (no available address, timeout, etc.)', 'bad stderr');
          print(hintLine, 'bad stderr');
          if (res === 'carrier') print(`  ↳ 等的時候 ${i.id} 的線被拔掉了：這一次啟用失敗`, 'hint');
          else print(`  ↳ 這一次 DHCP 等了 45 秒（ipv4.dhcp-timeout）還是沒拿到位址，IPv6 也沒有：這一次啟用失敗${I.rt && I.rt.note ? '（' + I.rt.note + '）' : ''}`, 'hint');
          byIf(rest[0], i);
          setCode(4); return;
        }
      }
      if (wasOff && live().rt.ip != null) { const { ip, gw } = live().rt; wEnd({ got: app.state.clock, ip, gw: gw != null }); await sleepSim(0.031); }
      print('Connection successfully activated (D-Bus active path: /org/freedesktop/NetworkManager/ActiveConnection/' + (2 + nics.indexOf(i)) + ')', 'ok');
      byIf(rest[0], i);
      setCode(0);
      return;
    }
    const real = ['add', 'clone', 'delete', 'down', 'edit', 'export', 'import', 'load', 'migrate', 'monitor', 'reload'].find((x) => x.startsWith(verb));
    if (real) print(`（這個模擬沒有 nmcli connection ${real}：有 show、modify、up。改 IP 用 sudo nmcli connection modify <名稱> …，再 sudo nmcli connection up <名稱>）`, 'warn');
    else { print(`Error: argument '${verb}' not understood. Try passing --help instead.`, 'bad stderr'); setCode(2); }
  }

  // ───────────────────── Linux 的網路指令 ─────────────────────
  /** 網卡的名稱是 eth0、wlan0（畫面上的中文名稱也認得） */
  const ifOf = (name) => dev.ifaces.find((x) => x.id === name || x.label === name);
  /** DHCP 伺服器的位址（伺服器在別的網段、經過 Relay 時，是伺服器自己的位址，不是轉送的那台路由器） */
  const dhcpServerIp = (rt) => {
    const sd = rt && rt.src === 'dhcp' ? st().devices[rt.server] : null;
    if (!sd) return null;
    const near = sd.ifaces.find((x) => x.rt && x.rt.ip != null && x.rt.bits && sameNet(x.rt.ip, rt.ip, x.rt.bits)) || sd.ifaces.find((x) => x.rt && x.rt.ip != null);
    return near ? near.rt.ip : null;
  };
  const needRoot = (what) => { print('RTNETLINK answers: Operation not permitted', 'bad'); print(`  ↳ ${what}要 root 權限：前面加 sudo`, 'hint'); };
  /** 這台的 DNS 伺服器（/etc/resolv.conf 的 nameserver） */
  const dnsOf = (i) => [...(i.rt && i.rt.v6 && i.rt.v6.dns ? i.rt.v6.dns.map(fmtIp6) : []), ...((i.rt && i.rt.dns) || []).map(fmtIp)];

  /**
   * iproute2 的 ip：addr、link、route、neigh、maddr（Docker 主機多了 docker0 與每個容器的 veth）。
   * 全域的選項寫在物件前面：-br 簡短、-s 統計、-4 / -6 只看一種位址
   */
  function linuxIp(argv0, sudo, env) {
    // iproute2 6.1（ui/term-ip.js）：物件前面的選項照 ip.c 的 main()、物件與子指令照 matches() 比開頭（ip a s、ip r g、ip -br -c a）
    const P = ipOptions(argv0);
    // 寫到 stderr 的錯誤；說明（usage）是一般的字，不標成錯誤的顏色
    const fail = (lines, code) => { const xs = [].concat(lines); for (const l of xs) print(l, xs.length > 2 ? 'pre stderr' : 'bad stderr'); setCode(code); };
    const notSim = (what) => { print(`這個模擬的 ip 沒有 ${what}`, 'warn'); setCode(1); };
    if (!P.o) { for (const l of P.out || []) print(l, 'pre'); if (P.err) fail(P.err, P.code); else setCode(P.code); return; }
    const o = P.o;
    if (o.batch != null) { notSim(`-batch（一次執行檔案 ${o.batch} 裡的每一行）：一行一行打 ip 指令`); return; }
    if (o.json) { notSim('-j（JSON 輸出）：不加 -j 看一般的輸出'); return; }
    if (!P.rest.length) { fail(IP_USAGE, 255); return; }
    const obj = ipObject(P.rest[0]);
    if (!obj) { fail(`Object "${P.rest[0]}" is unknown, try "ip help".`, 1); return; }
    if (obj === 'help') { fail(IP_USAGE, 255); return; }
    const kind = obj === 'neighbor' || obj === 'neighbour' ? 'neigh' : obj;
    if (!['address', 'maddress', 'route', 'rule', 'neigh', 'link', 'netns'].includes(kind)) { notSim(`${obj} 這個物件`); return; }
    if (o.fam === 'mpls' || o.fam === 'bridge') { notSim(`${o.fam === 'mpls' ? '-M（MPLS）' : '-B（bridge）'}這一類位址`); return; }
    // -c / -color：always 一定上色、auto 只有輸出是終端機（沒進管線、沒存成檔案）的時候；調色盤看 COLORFGBG
    const C = ipColors(ipColorOn(o, !piped()), env || {});
    const brief = o.brief > 0, stats = o.stats > 0, only6 = o.fam === 'inet6', only4 = o.fam === 'inet';
    const args = P.rest.slice(1), w0 = args[0];
    const sub = kind === 'maddress' || kind === 'netns' ? null : w0 == null ? 'show' : ipSub(kind, w0);
    const rest = args.slice(1);
    if (kind === 'netns') {
      // /run/netns 裡沒有東西：ip netns 什麼都不印
      if (w0 == null || ['list', 'show', 'lst'].some((x) => matches(w0, x))) return;
      notSim(`ip netns ${w0}（網路命名空間）`);
      return;
    }
    if (kind !== 'maddress' && !sub) { fail(ipUnknownSub(kind, w0), 255); return; }
    if (sub === 'help') { fail(IP_HELP[kind], 255); return; }
    // 改設定的子指令：一般使用者是核心拒絕（RTNETLINK answers: Operation not permitted，結束狀態 2）
    const denied = () => { if (sudo) return false; print('RTNETLINK answers: Operation not permitted', 'bad stderr'); print('  ↳ 改網路的設定要 root 權限：前面加 sudo', 'hint'); setCode(2); return true; };
    const noArg = () => { fail('Command line is not complete. Try option "help"', 255); };
    if (kind === 'rule') {
      // 原則路由的規則：沒有自己加的話就是核心預設的這幾條（IPv6 沒有 default 那一條）
      if (sub === 'show') {
        print('0:\tfrom all lookup local', 'pre');
        print('32766:\tfrom all lookup main', 'pre');
        if (!only6) print('32767:\tfrom all lookup default', 'pre');
        return;
      }
      if ((sub === 'add' || sub === 'delete' || sub === 'flush') && denied()) return;
      notSim(`ip rule ${sub}`);
      return;
    }
    if (kind === 'link' && (sub === 'set' || sub === 'change')) {
      // ip link set eth0 mtu 9000
      const name = rest[0] === 'dev' ? rest[1] : rest[0], i = ifOf(name || '');
      const k = rest.indexOf('mtu'), v = k >= 0 ? +rest[k + 1] : NaN;
      const ka = rest.findIndex((a, n) => n > 0 && a.length >= 4 && 'address'.startsWith(a));
      if (!i) { fail(`Cannot find device "${name || ''}"`, 1); return; }
      if (ka > 0) {
        // ip link set dev eth0 address aa:bb:cc:dd:ee:ff：改網卡用的 MAC。燒在網卡上的那一個還在（ethtool -P），設回去就復原
        const m = String(rest[ka + 1] || '').toLowerCase();
        if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(m)) { fail(`Error: "${rest[ka + 1] || ''}" is invalid lladdr.`, 1); return; }
        if (!sudo) { needRoot('改網卡的設定'); setCode(2); return; }
        // 第一個位元組的最低位元是 1 = 群播位址，不能當網卡自己的位址
        if ((parseInt(m.slice(0, 2), 16) & 1) || m === '00:00:00:00:00:00') { fail('RTNETLINK answers: Cannot assign requested address', 2); return; }
        if (m === permMac(i)) delete i.hwaddr; else i.hwaddr = m;
        ctx.commit(true);
        return;
      }
      if (k < 0) { print('用法：sudo ip link set <介面> mtu <68-9000>，或 sudo ip link set dev <介面> address <MAC>（這個模擬的 ip link set 只能改這兩個）', 'warn'); setCode(1); return; }
      if (!sudo) { needRoot('改網卡的設定'); setCode(2); return; }
      if (!(v >= 68 && v <= (jumboCapable(dev) && i.bind.t !== 'wlan' ? 9000 : 1500))) { fail('Error: mtu greater than device maximum.', 1); return; }
      if (v === 1500) delete i.mtu; else i.mtu = v;
      ctx.commit(true);
      return;
    }
    if (kind === 'link' && sub !== 'show') {
      if ((sub === 'add' || sub === 'replace' || sub === 'delete') && denied()) return;
      notSim(`ip link ${sub}${sub === 'add' || sub === 'delete' ? '（建立 / 刪掉虛擬的網路卡）' : ''}`);
      return;
    }
    if (kind === 'address' && sub !== 'show') {
      if (sub === 'flush') {
        if (!rest.length) { fail('Flush requires arguments.', 1); return; }
        if (!sudo) { fail('Failed to send flush request: Operation not permitted', 1); return; }
      } else if ((sub === 'add' || sub === 'change' || sub === 'replace' || sub === 'delete') && denied()) return;
      if (sub === 'add' || sub === 'change' || sub === 'replace' || sub === 'delete' || sub === 'flush') {
        print(`這個模擬不用 ip address ${sub} 改位址（真的電腦上這樣改，重開機或 NetworkManager 重新套用設定就不見了）：用 sudo nmcli connection modify …，或主機的「網路設定」`, 'warn');
        setCode(1);
        return;
      }
      notSim(`ip address ${sub}`);
      return;
    }
    const ctrs = dev.docker ? dev.docker.containers.filter((x) => x.state === 'running') : [];
    // 路由與鄰居表的一行：每一段後面都有一個空白（iproute2 就是這樣印，行尾也有）
    const famC = (v6, s) => C.fam(v6, s);
    if (kind === 'route') {
      if (sub === 'add' || sub === 'change' || sub === 'replace' || sub === 'prepend' || sub === 'append' || sub === 'test' || sub === 'delete') {
        if (denied()) return;
        print(`這個模擬不用 ip route ${sub} 改路由表（真的電腦上這樣改，重開機就不見了）：靜態路由到主機的「網路設定」加，或 sudo nmcli connection modify … +ipv4.routes`, 'warn');
        setCode(1);
        return;
      }
      if (sub === 'save' || sub === 'restore' || sub === 'showdump') { notSim(`ip route ${sub}`); return; }
      const v6get = (x) => st().v6 && (only6 || String(x || '').includes(':'));
      if (sub === 'flush' && !rest.length) { fail('"ip route flush" requires arguments.', 1); return; }
      if ((sub === 'get' && v6get(rest[0])) || ((sub === 'show' || sub === 'flush') && rest[0] === 'cache' && only6 && st().v6)) {
        // IPv6 的路徑 MTU：收到 Packet Too Big 之後，核心替那個目的地記一筆例外（10 分鐘過期）
        if (sub === 'flush') { if (!sudo) { fail('Failed to send flush request: Operation not permitted', 1); return; } clearPmtu(st(), dev); return; }
        const rows = pmtuRows(st(), dev);
        const one = (ip, get) => {
          const r = lookup6(dev, ip), e = rows.find((x) => x.ip === ip);
          if (!r) return null;
          return famC(true, fmtIp6(ip) + ' ') + (get ? famC(true, 'from :: ') : '') + (r.via != null ? 'via ' + famC(true, fmtIp6(r.via) + ' ') : '') + 'dev ' + C.ifname(r.iface.id + ' ')
            + (get ? `proto ${r.via == null ? 'kernel' : r.nd ? 'ra' : 'static'} src ` + famC(true, fmtIp6(src6For(dev, ip)) + ' ') : '') + `metric ${r.via == null ? 256 : 100} ${e ? `expires ${e.left}sec mtu ${e.mtu} ` : ''}pref medium `;
        };
        if (sub === 'get') {
          const ip = parseIp6(rest[0]);
          if (ip == null) { fail(`Error: inet6 prefix is expected rather than "${rest[0]}".`, 1); return; }
          const l = one(ip, true), e = rows.find((x) => x.ip === ip);
          if (!l) { fail('RTNETLINK answers: Network is unreachable', 2); return; }
          print(l, 'pre');
          if (e) print(`  ↳ mtu ${e.mtu}：路上的路由器回過 ICMPv6 Packet Too Big，核心記下往這個位址的封包最大只能 ${e.mtu} 位元組（${Math.ceil(e.left / 60)} 分鐘後過期；sudo ip -6 route flush cache 清掉）`, 'hint');
          return;
        }
        for (const e of rows) { const l = one(e.ip, false); if (l) print(l, 'pre'); }
        if (!rows.length) print('  ↳ 沒有例外的路由：還沒有收過 ICMPv6 Packet Too Big', 'hint');
        return;
      }
      if (sub === 'get') {
        // ip route get <位址>：實際會走哪一條（收到 ICMP Redirect 的目的地標 <redirected>）
        const a = rest.filter((x) => x !== 'fibmatch');
        if (!a.length) { fail('need at least a destination address', 1); return; }
        const ip = parseIp(a[0]);
        if (ip == null) { fail(`Error: ${only4 ? 'inet' : 'any valid'} prefix is expected rather than "${a[0]}".`, 1); return; }
        const rd = redirectRoute(st(), dev, ip), r = rd || lookupRoute(dev, ip);
        if (!r) { fail('RTNETLINK answers: Network is unreachable', 2); return; }
        const e = rd && redirectRows(st(), dev).find((x) => x.dst === ip), pm = pmtu4Rows(st(), dev).find((x) => x.dst === ip);
        print(famC(false, fmtIp(ip) + ' ') + (r.via != null ? 'via ' + famC(false, fmtIp(r.via) + ' ') : '') + 'dev ' + C.ifname(r.iface.id + ' ') + 'src ' + famC(false, fmtIp(r.iface.rt.ip) + ' ') + 'uid 1000 ', 'pre');
        // 路由例外（fib_nh_exception）：Redirect 與「需要分段」記在同一筆，expires 是最後更新的那一個的；鎖住的 MTU 印 mtu lock
        print(`    cache ${e ? '<redirected> ' : ''}${e || pm ? `expires ${pm ? pm.left : e.left}sec ` : ''}${pm ? `mtu ${pm.lock ? 'lock ' : ''}${pm.mtu} ` : ''}`, 'pre');
        if (pm) print(`  ↳ mtu ${pm.mtu}：路上的路由器回過 ICMP「需要分段」，核心記下往這個位址的封包最大只能 ${pm.mtu} 位元組${pm.lock ? '（比 552 小，照 552 記而且鎖住：不再設 DF）' : ''}，${Math.ceil(pm.left / 60)} 分鐘後過期；ping 與 UDP 比它大的會先切好（sudo ip route flush cache 清掉）`, 'hint');
        if (e) print(`  ↳ ${st().devices[e.by] ? st().devices[e.by].name : '路由器'} 用 ICMP Redirect 告訴這台「往 ${fmtIp(ip)} 直接找 ${fmtIp(e.gw)} 比較近」，大約 ${Math.ceil(e.left / 60)} 分鐘後過期（sudo ip route flush cache 清掉）`, 'hint');
        return;
      }
      if (sub === 'flush') {
        if (!sudo) { fail('Failed to send flush request: Operation not permitted', 1); return; }
        if (rest[0] === 'cache') { clearRedirects(st(), dev); clearPmtu4(st(), dev); return; }
        print('這個模擬不用 ip route flush 清掉路由表（清掉之後這台就連不出去了）：sudo ip route flush cache 只清掉 ICMP Redirect 記下的例外', 'warn');
        setCode(1);
        return;
      }
      // ip route show [SELECTOR]：dev（指定了就不再印 dev 那一段）、default / 網段（exact）、table、proto、scope；cache 是 ICMP Redirect 記下的例外
      const f = { dev: null, dst: null, table: 'main', proto: null, scope: null, cache: false };
      for (let k = 0; k < rest.length; k++) {
        const x = rest[k], next = () => (k + 1 < rest.length ? rest[++k] : null);
        if (x === 'cache') f.cache = true;
        else if (x === 'dev' || x === 'oif') { const v = next(); if (v == null) { noArg(); return; } f.dev = v; }
        else if (x === 'table') {
          const v = next();
          if (v == null) { noArg(); return; }
          if (!['main', 'local', 'all', '254', '255', '0'].includes(v)) { notSim(`ip route 的 table ${v}（這台只有 main 與 local 兩張路由表）`); return; }
          f.table = v === '254' ? 'main' : v === '255' ? 'local' : v === '0' ? 'all' : v;
        } else if (x === 'proto') { const v = next(); if (v == null) { noArg(); return; } f.proto = v; }
        else if (x === 'scope') { const v = next(); if (v == null) { noArg(); return; } f.scope = v; }
        else if (x === 'to' || x === 'exact' || x === 'root' || x === 'match') {
          if (x !== 'to' && x !== 'exact') { notSim(`ip route show 的 ${x}（只有 exact：一模一樣的網段）`); return; }
          const v = next(); if (v == null) { noArg(); return; } f.dst = v;
        } else if (f.dst == null) f.dst = x;
        else { fail(`Error: either "to" is duplicate, or "${x}" is a garbage.`, 255); return; }
      }
      if (f.dst === 'all' || f.dst === 'any') f.dst = null; // 任何網段
      if (f.dev && ifOf(f.dev)) f.dev = ifOf(f.dev).id;
      if (f.dev && f.dev !== 'lo' && !(f.dev === 'docker0' && dev.docker) && !ifOf(f.dev)) { fail(`Cannot find device "${f.dev}"`, 1); return; }
      if (f.cache) {
        if (only6) return;
        // 路由例外：ICMP Redirect 與「需要分段」記下的（同一個目的地合成一筆）
        const rds = redirectRows(st(), dev), pms = pmtu4Rows(st(), dev);
        for (const dst of [...new Set([...rds.map((x) => x.dst), ...pms.map((x) => x.dst)])].sort((a, b) => a - b)) {
          const e = rds.find((x) => x.dst === dst), pm = pms.find((x) => x.dst === dst);
          const r = e ? redirectRoute(st(), dev, dst) : lookupRoute(dev, dst);
          if (!r || (f.dev && r.iface.id !== f.dev)) continue;
          const via = e ? e.gw : r.via;
          print(famC(false, fmtIp(dst) + ' ') + (via != null ? 'via ' + famC(false, fmtIp(via) + ' ') : '') + (f.dev ? '' : 'dev ' + C.ifname(r.iface.id + ' ')), 'pre');
          print(`    cache ${e ? '<redirected> ' : ''}expires ${pm ? pm.left : e.left}sec ${pm ? `mtu ${pm.lock ? 'lock ' : ''}${pm.mtu} ` : ''}`, 'pre');
        }
        return;
      }
      // 這台的路由：main 表（預設閘道、直連的網段、靜態路由）與 local 表（自己的位址、廣播位址），照核心的順序（網段由小到大，default 最前面）
      const rows = [];
      const add = (r) => rows.push(r);
      if (only6) {
        add({ t: 'main', v6: true, dst: '::1', dev: 'lo', proto: 'kernel', metric: 256, pref: true });
        for (const i of dev.ifaces) {
          const v = i.rt && i.rt.v6;
          if (!v || v.ll == null) continue;
          for (const a of v.addrs) if (a.bits < 128) add({ t: 'main', v6: true, dst: `${fmtIp6(net6(a.ip, a.bits))}/${a.bits}`, dev: i.id, proto: a.src === 'slaac' ? 'ra' : 'kernel', metric: a.src === 'slaac' ? 100 : 256, pref: true });
          add({ t: 'main', v6: true, dst: 'fe80::/64', dev: i.id, proto: 'kernel', metric: 1024, pref: true });
          if (v.gw != null) add({ t: 'main', v6: true, dst: 'default', via: fmtIp6(v.gw), dev: i.id, proto: v.ra ? 'ra' : 'static', metric: 100, pref: v.ra ? v.ra.prio || 'medium' : true }); // RA 的 Router Preference
        }
        rows.sort((a, b) => (a.dst === 'default') - (b.dst === 'default'));
      } else {
        const v4 = [];
        for (const i of dev.ifaces) if (i.rt && i.rt.ip != null && i.rt.gw != null) add({ t: 'main', dst: 'default', via: fmtIp(i.rt.gw), dev: i.id, proto: i.mode === 'dhcp' ? 'dhcp' : 'static' });
        for (const i of dev.ifaces) {
          if (!i.rt || i.rt.ip == null) continue;
          const net = (i.rt.ip & (i.rt.bits ? 0xffffffff << (32 - i.rt.bits) : 0)) >>> 0, bc = (i.rt.ip | (i.rt.bits >= 32 ? 0 : 0xffffffff >>> i.rt.bits)) >>> 0;
          v4.push({ t: 'main', key: net, bits: i.rt.bits, dst: `${fmtIp(net)}/${i.rt.bits}`, dev: i.id, proto: 'kernel', scope: 'link', src: fmtIp(i.rt.ip) });
          v4.push({ t: 'local', key: i.rt.ip, bits: 32, type: 'local', dst: fmtIp(i.rt.ip), dev: i.id, proto: 'kernel', scope: 'host', src: fmtIp(i.rt.ip) });
          if (i.rt.bits < 31) v4.push({ t: 'local', key: bc, bits: 32, type: 'broadcast', dst: fmtIp(bc), dev: i.id, proto: 'kernel', scope: 'link', src: fmtIp(i.rt.ip) });
        }
        if (dev.docker) {
          v4.push({ t: 'main', key: 0xac110000, bits: 16, dst: '172.17.0.0/16', dev: 'docker0', proto: 'kernel', scope: 'link', src: '172.17.0.1', linkdown: !ctrs.length });
          v4.push({ t: 'local', key: 0xac110001, bits: 32, type: 'local', dst: '172.17.0.1', dev: 'docker0', proto: 'kernel', scope: 'host', src: '172.17.0.1' });
          v4.push({ t: 'local', key: 0xac11ffff, bits: 32, type: 'broadcast', dst: '172.17.255.255', dev: 'docker0', proto: 'kernel', scope: 'link', src: '172.17.0.1', linkdown: !ctrs.length });
        }
        v4.push({ t: 'local', key: 0x7f000000, bits: 8, type: 'local', dst: '127.0.0.0/8', dev: 'lo', proto: 'kernel', scope: 'host', src: '127.0.0.1' });
        v4.push({ t: 'local', key: 0x7f000001, bits: 32, type: 'local', dst: '127.0.0.1', dev: 'lo', proto: 'kernel', scope: 'host', src: '127.0.0.1' });
        v4.push({ t: 'local', key: 0x7fffffff, bits: 32, type: 'broadcast', dst: '127.255.255.255', dev: 'lo', proto: 'kernel', scope: 'link', src: '127.0.0.1' });
        // 靜態路由（ip route add … via … dev …）：例如多張網路卡的伺服器，後端的網段各走各的網路卡
        for (const r of ((dev.rt || {}).routes || []).filter((x) => x.type === 'S' && x.bits > 0 && !x.bad && x.iface && x.via != null)) v4.push({ t: 'main', key: r.net >>> 0, bits: r.bits, dst: `${fmtIp(r.net)}/${r.bits}`, via: fmtIp(r.via), dev: r.iface.id, static: true });
        // 核心的路由表是一棵照位址排的樹：先比位址，一樣的話短的前綴在前
        v4.sort((a, b) => a.key - b.key || a.bits - b.bits);
        rows.push(...v4);
      }
      const sel = rows.filter((r) => (f.table === 'all' || r.t === f.table) && (!f.dev || r.dev === f.dev) && (!f.proto || r.proto === f.proto || (f.proto === 'boot' && r.static))
        && (!f.scope || (r.scope || 'global') === f.scope) && (f.dst == null || r.dst === f.dst || (f.dst === '0/0' && r.dst === 'default') || (!r.dst.includes('/') && r.dst !== 'default' && f.dst === r.dst + (r.v6 ? '/128' : '/32'))));
      if (f.dst != null && f.dst !== 'default' && f.dst !== 'all' && !(only6 ? parseIp6(f.dst.split('/')[0]) != null : parseIp(f.dst.split('/')[0]) != null)) { fail(`Error: ${only6 ? 'inet6' : only4 ? 'inet' : 'any valid'} prefix is expected rather than "${f.dst}".`, 1); return; }
      for (const r of sel) {
        const p = [];
        if (r.type) p.push(r.type + ' ');
        p.push(r.dst === 'default' ? 'default ' : famC(!!r.v6, r.dst + ' '));
        if (f.table === 'all' && r.t === 'local') p.push('table local ');
        if (r.via) p.push('via ' + famC(!!r.v6, r.via + ' '));
        if (!f.dev) p.push('dev ' + C.ifname(r.dev + ' '));
        if (r.proto) p.push(`proto ${r.proto} `);
        if (r.scope) p.push(`scope ${r.scope} `);
        if (r.src) p.push('src ' + famC(false, r.src + ' '));
        if (r.metric != null) p.push(`metric ${r.metric} `);
        if (r.linkdown) p.push('linkdown ');
        if (r.pref) p.push(`pref ${r.pref === true ? 'medium' : r.pref} `);
        print(p.join(''), 'pre');
      }
      if (!only6 && f.table === 'main' && !f.dev && f.dst == null && !f.proto && !f.scope && !dev.ifaces.some((i) => i.rt && i.rt.ip != null && i.rt.gw != null)) {
        const statics = rows.some((r) => r.static);
        print(statics ? '  ↳ 沒有 default 那一行：這台沒有預設閘道，只到得了直連的網段與上面列出的靜態路由' : '  ↳ 沒有 default 那一行：這台沒有預設閘道，只到得了同一個網段', 'hint');
      }
      return;
    }
    if (kind === 'neigh') {
      // 鄰居表：IPv4 的部分就是 ARP 快取，IPv6 的部分是用 Neighbor Solicitation 問來的（-4 / -6 只看一種）
      if (sub === 'flush') {
        if (!rest.length) { fail('Flush requires arguments.', 1); print('  ↳ sudo ip neigh flush all（或 flush dev eth0）', 'hint'); return; }
        if (!sudo) { needRoot('清掉鄰居表'); setCode(2); return; }
        if (!only6) clearArp(st(), dev);
        if (!only4) clearNd(st(), dev);
        app.refreshLive();
        return;
      }
      if (sub === 'delete') {
        const ip = parseIp(rest[0] || ''), tbl = ((st().dyn || {}).arp || {})[dev.id];
        const ip6 = ip == null ? parseIp6(rest[0] || '') : null, tbl6 = ((st().dyn || {}).nd6 || {})[dev.id];
        if (ip == null && ip6 == null) { print('用法：sudo ip neigh del <IP> dev eth0', 'warn'); setCode(1); return; }
        if (!sudo) { needRoot('改鄰居表'); setCode(2); return; }
        const failT = ((st().dyn || {}).arpFail || {})[dev.id];
        if (ip != null && ((tbl && tbl[ip] != null) || (failT && failT[ip]))) { if (tbl) delete tbl[ip]; if (failT) delete failT[ip]; app.refreshLive(); }
        else if (ip6 != null && tbl6 && tbl6[fmtIp6(ip6)]) { delete tbl6[fmtIp6(ip6)]; app.refreshLive(); }
        else fail('RTNETLINK answers: No such file or directory', 2);
        return;
      }
      if (sub !== 'show') {
        if ((sub === 'add' || sub === 'change' || sub === 'replace') && denied()) return;
        notSim(`ip neigh ${sub}`);
        return;
      }
      // ip neigh show [dev 介面] [位址] [nud 狀態]：指定了 dev 就不再印 dev 那一段
      const f = { dev: null, to: null, nud: null };
      for (let k = 0; k < rest.length; k++) {
        const x = rest[k], next = () => (k + 1 < rest.length ? rest[++k] : null);
        if (x === 'dev') { const v = next(); if (v == null) { noArg(); return; } f.dev = v; }
        else if (x === 'nud') {
          const v = next(); if (v == null) { noArg(); return; }
          const S = ['delay', 'failed', 'incomplete', 'noarp', 'none', 'permanent', 'probe', 'reachable', 'stale', 'all'];
          if (!S.includes(v.toLowerCase())) { fail(`Error: argument "${v}" is wrong: nud state is bad`, 255); return; }
          f.nud = v.toUpperCase();
        } else if (x === 'to') { const v = next(); if (v == null) { noArg(); return; } f.to = v; }
        else if (f.to == null) f.to = x;
        else { fail(`Error: either "to" is duplicate, or "${x}" is a garbage.`, 255); return; }
      }
      if (f.dev && f.dev !== 'lo' && !ifOf(f.dev)) { fail(`Cannot find device "${f.dev}"`, 1); return; }
      // 問不到的位址也列出來：INCOMPLETE（還在問）、FAILED（問了三次都沒有回答，沒有 lladdr）
      const have = only6 ? [] : arpRows(st(), dev), haveIp = new Set(have.map((r) => r.ip));
      const rows = [...have, ...(only6 ? [] : arpFailRows(st(), dev).filter((r) => !haveIp.has(r.ip)))].sort((a, b) => a.ip - b.ip), up = dev.ifaces.filter((x) => x.rt && x.rt.ip != null);
      const ND = { REACH: 'REACHABLE', STALE: 'STALE', DELAY: 'DELAY', PROBE: 'PROBE', INCMP: 'FAILED' };
      const all = [];
      for (const r of rows) {
        const i = up.find((x) => sameNet(r.ip, x.rt.ip, x.rt.bits)) || up[0];
        all.push({ v6: false, ip: fmtIp(r.ip), dev: i ? i.id : 'eth0', mac: r.state ? null : r.mac, state: r.state || (r.age < 30 ? 'REACHABLE' : 'STALE') });
      }
      // IPv6：REACHABLE 30 秒沒再確認就變 STALE（項目還在、照樣能用）；用到 STALE 的項目是 DELAY，5 秒後用單點傳送的 NS 確認 (PROBE)
      const rows6 = only4 ? [] : ndRows(st(), dev);
      for (const r of rows6) all.push({ v6: true, ip: r.key, dev: r.iface, mac: r.mac || null, router: !!r.router, state: ND[r.state] });
      const inTo = (x) => {
        if (f.to == null) return true;
        const [a, b] = f.to.split('/');
        if (x.v6) { const p = parseIp6(a), q = parseIp6(x.ip); return p != null && q != null && (b == null ? p === q : net6(p, +b) === net6(q, +b)); }
        const p = parseIp(a), q = parseIp(x.ip);
        return p != null && q != null && (b == null ? p === q : sameNet(p, q, +b));
      };
      const shown = all.filter((x) => (!f.dev || x.dev === f.dev) && inTo(x) && (!f.nud || f.nud === 'ALL' || x.state === f.nud));
      for (const x of shown) print(famC(x.v6, x.ip + ' ') + (f.dev ? '' : 'dev ' + C.ifname(x.dev + ' ')) + (x.mac ? 'lladdr ' + C.mac(x.mac + ' ') : '') + (x.router ? 'router ' : '') + x.state + ' ', 'pre');
      if (shown.some((r) => r.state === 'INCOMPLETE') && !app.neighIncTold) { app.neighIncTold = true; print('  ↳ INCOMPLETE：ARP 已經問出去了、還在等回答（每秒再問一次），還沒有 MAC；送往這個位址的封包先在核心裡排隊。3 秒後還是問不到就變成 FAILED', 'hint'); }
      if (shown.some((r) => r.state === 'FAILED' && !r.v6) && !app.neighFailTold) { app.neighFailTold = true; print('  ↳ FAILED：問了三次 ARP 都沒有回答（沒有這台、關機了、線沒接上，或不在同一個 VLAN）。項目會一直留著，直到下一次問到或 sudo ip neigh flush all', 'hint'); }
      if (!all.length) print(only6 ? '  ↳ IPv6 的鄰居表是空的：先 ping 一個 IPv6 位址，電腦才會用 Neighbor Solicitation 去問它的 MAC' : '  ↳ 鄰居表（ARP 快取）是空的：先 ping 一個位址，電腦才會去問它的 MAC。項目一陣子沒用到就會過期', 'hint');
      return;
    }
    if (kind === 'maddress') {
      // 加入的群播群組（224.0.0.1 是每台主機都在的 all-hosts 群組）
      print('1:\tlo', 'pre');
      print('\tinet  224.0.0.1', 'pre');
      dev.ifaces.forEach((i, k) => {
        print(`${k + 2}:\t${i.id}`, 'pre');
        print('\tlink  01:00:5e:00:00:01', 'pre');
        for (const g of ['224.0.0.1', ...(dev.igmp || [])]) print(`\tinet  ${g}`, g === '224.0.0.1' ? 'pre' : 'ok');
      });
      return;
    }
    // ip address / ip link（ipaddress.c 的 ipaddr_list_flush_or_save）
    const doLink = kind === 'link', fam = doLink ? 'link' : o.fam;
    const f = { dev: null, scope: null, up: false, to: null, label: null, flags: [] };
    // get_filter：位址的旗標（dynamic = 沒有 permanent、primary = 沒有 secondary；前面加 - 是反過來）
    const FLAG = ['permanent', 'dynamic', 'secondary', 'primary', 'temporary', 'tentative', 'deprecated', 'dadfailed', 'home', 'nodad', 'mngtmpaddr', 'noprefixroute', 'autojoin', 'optimistic', 'stable-privacy'];
    for (let k = 0; k < rest.length; k++) {
      const x = rest[k], next = () => (k + 1 < rest.length ? rest[++k] : null);
      if (x === 'to') { const v = next(); if (v == null) { noArg(); return; } f.to = v; }
      else if (x === 'scope') {
        const v = next(); if (v == null) { noArg(); return; }
        if (!['host', 'link', 'global', 'site', 'all', '0', '200', '253', '254'].includes(v)) { fail([`Error: argument "${v}" is wrong: invalid "scope"`, ''], 255); return; }
        f.scope = { 0: 'global', 200: 'site', 253: 'link', 254: 'host' }[v] || v;
      } else if (x === 'up') f.up = true;
      else if (!doLink && FLAG.includes(x.replace(/^-/, ''))) f.flags.push(x);
      else if (x === 'label') { const v = next(); if (v == null) { noArg(); return; } f.label = v; }
      else if (['group', 'master', 'vrf', 'type'].includes(x)) { notSim(`ip ${doLink ? 'link' : 'address'} show 的 ${x}`); return; }
      else if (x === 'nomaster') { /* 這台的網路卡都沒有 master（veth 接在 docker0 的除外） */ }
      else {
        let d = x;
        if (x === 'dev') { d = next(); if (d == null) { noArg(); return; } }
        else if (matches(x, 'help')) { fail(doLink ? IP_HELP.link : IP_HELP.address, 255); return; }
        if (f.dev != null) { fail(`Error: either "dev" is duplicate, or "${d}" is a garbage.`, 255); return; }
        f.dev = d;
      }
    }
    // 這台的網路卡（ifindex 1 是 lo），docker 主機多了 docker0 與每個容器的 veth
    const lft = (sec) => (sec == null ? 'forever' : Math.max(0, Math.ceil(sec)) + 'sec');
    const v6Of = (i) => (i.rt && i.rt.v6 && i.rt.v6.ll != null ? i.rt.v6 : null);
    const links = [];
    const notes = [];
    let dyn6 = false, tmp6 = false;
    links.push({
      idx: 1, name: 'lo', flags: 'LOOPBACK,UP,LOWER_UP', mtu: 65536, qdisc: 'noqueue', state: 'UNKNOWN', qlen: 1000, type: 'loopback', mac: '00:00:00:00:00:00', brd: '00:00:00:00:00:00',
      addrs: [
        { v6: false, ip: '127.0.0.1', bits: 8, scope: 'host', flags: [], set: ['permanent'], label: 'lo', valid: 'forever', pref: 'forever' },
        { v6: true, ip: '::1', bits: 128, scope: 'host', flags: ['noprefixroute'], set: ['permanent', 'noprefixroute'], valid: 'forever', pref: 'forever' },
      ],
    });
    let n = 1;
    for (const i of dev.ifaces) {
      n++;
      const rt = i.rt || {}, up = !!rt.link, v6 = v6Of(i), wl = i.bind.t === 'wlan';
      const L = { idx: n, name: i.id, flags: up ? 'BROADCAST,MULTICAST,UP,LOWER_UP' : 'NO-CARRIER,BROADCAST,MULTICAST,UP', mtu: ipMtu(st(), dev, i), qdisc: wl ? 'noqueue' : 'fq_codel', state: up ? 'UP' : 'DOWN', qlen: 1000,
        type: 'ether', mac: String(rt.mac || '').toLowerCase(), brd: 'ff:ff:ff:ff:ff:ff', perm: i.hwaddr ? permMac(i) : null, cls: up ? 'pre' : 'warn', addrs: [], iface: i };
      if (rt.ip != null) {
        const ll = rt.src === 'apipa', dyn = i.mode === 'dhcp' && !ll;
        L.addrs.push({ v6: false, ip: fmtIp(rt.ip), bits: rt.bits, brd: fmtIp((rt.ip | (rt.bits >= 32 ? 0 : 0xffffffff >>> rt.bits)) >>> 0), scope: ll ? 'link' : 'global', flags: dyn ? ['dynamic'] : [], set: dyn ? ['dynamic'] : ['permanent'], label: i.id,
          valid: lft(rt.exp != null && !ll ? rt.exp - st().clock : null), pref: lft(rt.exp != null && !ll ? rt.exp - st().clock : null), cls: ll ? 'warn' : 'pre' });
      }
      if (v6) {
        for (const a of addrs6(v6)) {
          const fl = a.tmp ? ['temporary', ...(a.dep ? ['deprecated'] : []), 'dynamic'] : a.src === 'slaac' ? ['dynamic', 'mngtmpaddr', 'noprefixroute'] : a.src === 'dhcp6' ? ['dynamic', 'noprefixroute'] : [];
          const l = lft6(st(), i, a);
          L.addrs.push({ v6: true, ip: fmtIp6(a.ip), bits: a.bits, scope: 'global', flags: fl, set: fl.length ? fl : ['permanent'], valid: l ? Math.ceil(l.valid) + 'sec' : 'forever', pref: l ? Math.ceil(l.pref) + 'sec' : 'forever', src: a.src, tmp: a.tmp });
        }
        const fl = privacy6(dev) ? ['noprefixroute'] : [];
        L.addrs.push({ v6: true, ip: fmtIp6(v6.ll), bits: 64, scope: 'link', flags: fl, set: ['permanent', ...fl], valid: 'forever', pref: 'forever' });
      }
      links.push(L);
    }
    if (dev.docker) {
      // 沒有容器的時候 docker0 沒有接任何一條 veth：NO-CARRIER、state DOWN
      links.push({ idx: ++n, name: 'docker0', flags: ctrs.length ? 'BROADCAST,MULTICAST,UP,LOWER_UP' : 'NO-CARRIER,BROADCAST,MULTICAST,UP', mtu: 1500, qdisc: 'noqueue', state: ctrs.length ? 'UP' : 'DOWN', type: 'ether', mac: '02:42:5e:9a:1c:07', brd: 'ff:ff:ff:ff:ff:ff', docker: true,
        addrs: [{ v6: false, ip: '172.17.0.1', bits: 16, brd: '172.17.255.255', scope: 'global', flags: [], set: ['permanent'], label: 'docker0', valid: 'forever', pref: 'forever' }] });
      for (const x of ctrs) {
        n++;
        // veth 的 MAC 是核心亂數產生的（eth_random_addr：第一個位元組清掉群播位元、設定本地管理位元）
        const b0 = ((parseInt(x.id.slice(0, 2), 16) & 0xfe) | 0x02).toString(16).padStart(2, '0');
        links.push({ idx: n, name: `veth${x.id.slice(1, 8)}@if${2 * n}`, flags: 'BROADCAST,MULTICAST,UP,LOWER_UP', mtu: 1500, qdisc: 'noqueue', master: 'docker0', state: 'UP', type: 'ether', docker: true, netnsid: 0,
          mac: `${b0}:${x.id.slice(2, 4)}:${x.id.slice(4, 6)}:1e:0b:${x.ip.split('.')[3].padStart(2, '0').slice(-2)}`, brd: 'ff:ff:ff:ff:ff:ff', addrs: [] });
      }
    }
    // dev 指定的網路卡（veth 的名字可以只打 @ 前面那一段）
    const byName = (x) => links.find((l) => l.name === x || l.name.split('@')[0] === x || (l.iface && l.iface.label === x));
    if (f.dev != null && !byName(f.dev)) { fail(`Device "${f.dev}" does not exist.`, 1); return; }
    // 位址的篩選：-4 / -6、scope、to 網段、label（fnmatch 的萬用字元）、旗標
    const glob = (p) => new RegExp('^' + p.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    const inPfx = (a) => {
      if (f.to == null) return true;
      const [x, b] = f.to.split('/');
      if (a.v6) { const p = parseIp6(x), q = parseIp6(a.ip); return p != null && q != null && (b == null ? p === q : net6(p, +b) === net6(q, +b)); }
      const p = parseIp(x), q = parseIp(a.ip);
      return p != null && q != null && (b == null ? p === q : sameNet(p, q, +b));
    };
    const toFam = f.to == null ? null : f.to.includes(':') ? 'inet6' : 'inet';
    const fam2 = fam || toFam;
    const flagOk = (a) => f.flags.every((x) => {
      const inv = x.startsWith('-'), nm = x.replace(/^-/, '');
      const has = nm === 'dynamic' ? !a.set.includes('permanent') : nm === 'primary' ? !a.set.includes('secondary') && !a.set.includes('temporary') : nm === 'secondary' ? a.set.includes('temporary') : a.set.includes(nm);
      return inv ? !has : has;
    });
    const addrOk = (L, a) => (!fam2 || fam2 === 'link' || (fam2 === 'inet6') === a.v6) && (!f.scope || f.scope === 'all' || a.scope === f.scope) && inPfx(a) && flagOk(a)
      && (!f.label || glob(f.label).test(a.label || L.name));
    let shown = links.filter((L) => f.dev == null || L === byName(f.dev));
    // ipaddr_filter：-4 / -6 或有篩選的時候，沒有符合的位址的網路卡整個不列（完全沒有位址的網路卡，沒指定 -4 / -6 的話照列）
    if (!doLink && fam2 !== 'link') shown = shown.filter((L) => L.addrs.some((a) => addrOk(L, a)) || (!L.addrs.length && !fam2));
    const SL = o.oneline ? '\\' : null;
    const linkHead = (L) => `${L.idx}: ` + C.ifname(`${L.name}: `) + `<${L.flags}> mtu ${L.mtu} qdisc ${L.qdisc} ` + (L.master ? `master ${L.master} ` : '') + 'state ' + C.state(L.state, L.state + ' ')
      + (doLink ? 'mode DEFAULT ' : '') + 'group default ' + (L.qlen ? `qlen ${L.qlen}` : '');
    const linkAddr = (L) => `    link/${L.type} ` + C.mac(L.mac) + ' brd ' + C.mac(L.brd) + (L.perm ? ' permaddr ' + C.mac(L.perm) : '') + (L.netnsid != null ? ` link-netnsid ${L.netnsid}` : '');
    const statLines = (L) => {
      const i = L.iface;
      if (!stats || !i || !i.bind.port) return [];
      const x = counters(st(), dev.id, i.bind.port), rxErr = x.crc + x.runts + (x.giants || 0);
      if (x.giants) notes.push(`${i.id} 收到 ${x.giants} 個比網卡的 MTU 還大的訊框，被丟掉了：網段裡有人開了 Jumbo Frame，這台沒有`);
      if (rxErr - (x.giants || 0) > 0 || x.late) notes.push(`${i.id} 有收送的錯誤：ethtool -S ${i.id} 看是哪一種（CRC、late collision…），ethtool ${i.id} 看雙工`);
      if (x.imc) notes.push('收到的群播 (mcast) 大多是交換器的 STP BPDU（每 2 秒一個）');
      return [
        ['    RX:  bytes packets errors dropped  missed   mcast', 'pre'],
        [`    ${String(x.ib).padStart(10)} ${String(x.ip).padStart(7)} ${String(rxErr).padStart(6)} ${'0'.padStart(7)} ${'0'.padStart(7)} ${String(x.imc).padStart(7)}`, rxErr ? 'bad' : 'pre'],
        ['    TX:  bytes packets errors dropped carrier collsns', 'pre'],
        [`    ${String(x.ob).padStart(10)} ${String(x.op).padStart(7)} ${String(x.late).padStart(6)} ${'0'.padStart(7)} ${'0'.padStart(7)} ${String(x.coll || 0).padStart(7)}`, x.late ? 'bad' : 'pre'],
      ];
    };
    // 一個位址的兩行（print_addrinfo）：每一段後面都有空白，所以沒有 label 的 inet6 那一行結尾是空白
    const addrLines = (L, a) => [
      [`    ${a.v6 ? 'inet6' : 'inet'} ` + C.fam(a.v6, a.ip) + `/${a.bits} ` + (a.brd ? 'brd ' + C.fam(a.v6, a.brd + ' ') : '') + `scope ${a.scope} ` + a.flags.map((x) => x + ' ').join('') + (a.label || ''), a.cls || 'pre'],
      [`       valid_lft ${a.valid} preferred_lft ${a.pref}`, 'pre'],
    ];
    if (brief) {
      // ip -br：一張網路卡一行（名稱 16 格、狀態 14 格，顏色把補的空白也包進去）
      for (const L of shown) {
        const head = C.ifname(L.name.padEnd(16) + ' ') + C.state(L.state, L.state.padEnd(14) + ' ');
        const body = doLink || fam2 === 'link' ? C.mac(L.mac + ' ') + `<${L.flags}> ` : L.addrs.filter((a) => addrOk(L, a)).map((a) => C.fam(a.v6, a.ip) + `/${a.bits} `).join('');
        print(head + body, L.cls || 'pre');
      }
      return;
    }
    for (const L of shown) {
      const block = [];
      const label = !doLink && f.label != null; // 用 label 篩選的時候只印位址，不印網路卡那兩行
      const noLink = !doLink && fam2 !== 'link' && !!SL; // ip -o address：只印位址，每一行前面是「編號: 名稱」
      if (!label && !noLink) {
        block.push([linkHead(L), L.cls || 'pre']);
        if (!fam2 || fam2 === 'link' || o.details) block.push([linkAddr(L), 'pre']);
        if (doLink) block.push(...statLines(L));
      }
      if (SL && block.length) print(block.map((b) => b[0]).join(SL), block.some((b) => b[1] === 'warn') ? 'warn' : 'pre');
      else for (const b of block) print(b[0], b[1]);
      if (!doLink && fam2 !== 'link') {
        for (const a of L.addrs) {
          if (!addrOk(L, a)) continue;
          if (a.v6 && (a.src === 'slaac' || a.src === 'dhcp6')) dyn6 = true;
          if (a.tmp) tmp6 = true;
          const ls = addrLines(L, a);
          // ip -o：「編號: 名稱」接著位址，兩行用 \ 接成一行
          if (SL) print(`${L.idx}: ${L.name.split('@')[0]}` + ls.map((x) => x[0]).join(SL), ls[0][1]);
          else for (const x of ls) print(x[0], x[1]);
        }
      }
      // ip -s address：計數器印在位址的後面（ip -s link 是接在 link/ether 那一行後面）
      if (!doLink && !label && !noLink) for (const s of statLines(L)) print(s[0], s[1]);
      const i = L.iface;
      if (i && !doLink && fam2 !== 'link') {
        const rt = i.rt || {}, v6 = v6Of(i);
        if (rt.src === 'apipa') notes.push(`${i.id} 的 169.254.x.x 是 dhcpcd 的 IPv4LL 位址（RFC 3927，Windows 叫 APIPA）：向 DHCP 要不到位址，dhcpcd 自己挑了一個。沒有閘道，只能和同網段裡同樣情況的主機互通${rt.note ? '（' + rt.note + '）' : ''}`);
        else if (rt.link && rt.ip == null && !only6) notes.push(`${i.id} 沒有 IPv4 位址${rt.note ? '：' + rt.note : ''}`);
        if (rt.held) notes.push(`${i.id} 目前連不到 DHCP 伺服器，先繼續用還沒到期的租約（valid_lft 是剩下的秒數）`);
        if (v6 && v6.dhcp && !v6.dhcp.ok) notes.push(`${i.id} 的 DHCPv6 失敗：${v6.dhcp.why}`);
      }
      if (i && !(i.rt || {}).link) notes.push(`${i.id} 是 NO-CARRIER / DOWN：${i.bind.t === 'wlan' ? 'Wi-Fi 沒有連上' : '網路線沒有接上，或對面的連接埠沒有啟用'}${(i.rt || {}).note && (i.rt || {}).ip == null ? '（' + i.rt.note + '）' : ''}`);
    }
    if (dev.docker && f.dev == null && shown.some((L) => L.docker)) print('（容器的 172.17.0.x 只存在主機裡的 docker0 橋接網路：每個容器用一條 veth 接上去。外面要連，靠的是發佈的連接埠，docker ps 的 PORTS 欄）', 'hint');
    if (dyn6) notes.push('inet6 那幾行：dynamic mngtmpaddr 是照路由器通告 (RA) 的前綴自己組出來的（SLAAC）；/128 的 dynamic 是 DHCPv6 給的；scope link 的 fe80:: 是每張網卡都有的連結本機位址');
    if (tmp6) notes.push('temporary 是暫時位址（隱私延伸）：這台往外連線時用它當來源，大約一天換一個，舊的變成 deprecated、七天後消失。別人要連進來請用 mngtmpaddr 那一個，它不會變；兩個的後 64 位元都不是從 MAC 算出來的');
    for (const x of notes) print('  ↳ ' + x, 'hint');
  }

  /** 燒在網卡上的 MAC（ip link set … address 改的是另外一個） */
  function permMac(i) { return String(ifaceMac(dev, { ...i, hwaddr: null }) || '').toLowerCase(); }
  /** ethtool eth0：速率、雙工、有沒有連線；ethtool -S eth0：網卡的計數器 */
  /**
   * tcpdump 4.99.4 / libpcap 1.10.4（ui/term-tcpdump.js）：sudo 才能抓（-D 列網路卡、-r 讀檔案不用）。抓的是經過網路卡的訊框（engine/wire.js 的 tap），
   * 從真正的位元組解碼，和匯出的 .pcap 是同一份；一邊收一邊印，到 Ctrl+C 或 -c 抓滿為止（ui/jobs.js）
   */
  /**
   * ss（iproute2 6.1.0，ui/term-ss.js）：socket 的清單由 engine/hostsock.js 從模擬的狀態組出來。
   * 輸出是終端機的時候照畫面寬度排版；-r 與過濾式裡的名稱照 nsswitch.conf（/etc/hosts，再問 DNS，查詢是真的封包）
   */
  /**
   * 正在跑的這個指令在程式表上的樣子：bash 照管線的順序 fork 出每一段（各拿一個 pid）；sudo 的話之後還有監看的 sudo 與指令本身。
   * 回傳 { pid0, segs, sudo, pid（這個指令自己的 pid） }
   */
  function cmdRun(sudo, line) {
    const head = sudo ? String(line).trim().replace(/^sudo\s+/, '') : String(line).trim();
    const segs = [head, ...((pipeOf(app, dev.id) || {}).rest || [])];
    const pid0 = allocPid(st(), dev.id, segs.length + (sudo ? 2 : 0));
    return { pid0, segs, sudo, pid: sudo ? pid0 + segs.length + 1 : pid0 };
  }
  /** ps、uptime、free、w、who、users：程式表、記憶體、負載都從 engine/proctab.js 來 */
  async function procpsCmd(c, sudo, line, env) {
    const words = shellWords(line, shVars()).slice(sudo ? 2 : 1);
    const run = cmdRun(sudo, line);
    const tab = procTable(st(), dev, { user: USER, cmd: run }), mem = memInfo(st(), dev, tab);
    const tty = sudo ? 'pts/0' : 'tty1', ttyDev = sudo ? 136 << 8 : (4 << 8) | 1;
    const zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(dev);
    const ctx = { state: st(), dev, tab, mem, load: loadAvg(st(), dev, tab), now: deviceTime(st(), dev).ms, zone, env, cols: cols(), rows: rows(), stdinTty: tty, euid: sudo ? 0 : 1000,
      tty, ttyDev, acct: accounts({ user: USER, docker: !!dev.docker, dev }), devs: devNodes(sudo), kernel: KERNEL.release,
      environ: Object.entries(env).map(([k, v]) => `${k}=${v}`).join(' ') };
    const r = c === 'ps' ? psCmd(words, ctx) : procpsRun(c, words, ctx);
    for (const l of r.err) print(l, 'bad stderr');
    setCode(r.code);
    if (!r.every) {
      for (const l of r.out) print(l, 'pre stdout');
      if (r.cut && !app.psCutTold && (app.psCutTold = true))
        print(`  ↳ 畫面只有 ${r.cut} 個字寬：ps 輸出到終端機時，最後一欄（COMMAND）切在畫面的寬度（真的終端機也一樣）。看完整的指令：ps auxww（w 給兩次是不限寬度），或接到管線（ps aux | cat）`, 'hint');
      return null;
    }
    // free -s N（-c 次數）：印一次、空一行（-L 不空），照模擬時鐘等 N 秒再讀一次 /proc/meminfo；沒有 -c 就一直印到按 Ctrl+C
    const frame = () => { const t2 = procTable(st(), dev, { user: USER, cmd: run }); return procpsRun(c, words, { ...ctx, tab: t2, mem: memInfo(st(), dev, t2), now: deviceTime(st(), dev).ms }).frame(); };
    let lines = r.frame();
    for (let k = 1; ; k++) {
      for (const l of lines) print(l, 'pre stdout');
      if (r.count && k >= r.count) return null;
      if (!r.line) print('', 'pre stdout');
      if (k === 1 && app.paused && !piped()) print(`  ↳ 模擬時間暫停中：按上方的繼續，free 才會每 ${r.every} 秒再印一次`, 'hint');
      if ((await sleepSim(r.every)).aborted) return 'aborted';
      lines = frame();
    }
  }
  /** /dev 底下的裝置（ps -t 照名稱找 tty）：{ 路徑: { chr（字元裝置）, dev（major << 8 | minor） } } */
  function devNodes(sudo) {
    const d = {}, chr = (p, ma, mi) => { d[p] = { chr: true, dev: (ma << 8) | mi }; };
    chr('/dev/tty', 5, 0); chr('/dev/console', 5, 1); chr('/dev/ptmx', 5, 2);
    for (let i = 0; i < 64; i++) chr(`/dev/tty${i}`, 4, i);
    for (let i = 0; i < 32; i++) chr(`/dev/ttyS${i}`, 4, 64 + i);
    for (const [n, mi] of [['mem', 1], ['null', 3], ['port', 4], ['zero', 5], ['full', 7], ['random', 8], ['urandom', 9], ['kmsg', 11]]) chr(`/dev/${n}`, 1, mi);
    if (sudo) chr('/dev/pts/0', 136, 0);
    for (const b of ['sda', 'sda1', 'sda2', 'loop0', 'loop1', 'loop2', 'loop3', 'dm-0']) d[`/dev/${b}`] = { chr: false, dev: 0 };
    return d;
  }
  function ssCmd(sudo, line) {
    const words = shellWords(line, shVars()).slice(sudo ? 2 : 1);
    const { name, resolve } = hostNames();
    const readF = (p) => { const x = readFile(p); return x.err ? { ok: false, why: x.err } : { ok: true, text: (x.lines || []).join('\n') }; };
    ssAfter(sudo, words, name, resolve, readF, line);
  }
  /**
   * lsof：bash fork 出 lsof（管線的話每一段各一個 pid），lsof 再 fork 一個子程式替它做 stat / readlink（只查網路的時候不 fork）。
   * 名稱（lsof /var/log/syslog、+D 目錄）照模擬裡有的檔案找：家目錄與 /tmp 是模擬的檔案，其他的是有程式開著的那些與常見的目錄
   */
  async function lsofCmd(sudo, line, env) {
    const words = shellWords(line, shVars()).slice(sudo ? 1 : 0);
    const run = cmdRun(sudo, line), home = `/home/${USER}`, cwd = pwd(), mounts = mountsOf(dev);
    const acct = accounts({ user: USER, docker: !!dev.docker, dev });
    const { name, resolve } = hostNames();
    const zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(dev);
    let child = null, known = null;
    const gather = (o = {}) => {
      if (o.child && child == null) child = allocPid(st(), dev.id, 1);
      return procFiles(st(), dev, { user: USER, cmd: run, cwd, lsof: run.pid, child: o.child ? child : null, piped: piped() });
    };
    // 有程式開著的檔案與它們上面的目錄（名稱、+D 用）
    const knownPaths = () => {
      if (known) return known;
      known = new Set(['/', '/etc', '/tmp', '/home', home, '/usr', '/usr/bin', '/usr/sbin', '/usr/lib', '/var', '/var/log', '/var/lib', '/var/cache', '/dev', '/proc', '/sys', '/run', '/boot', '/opt', '/srv', '/mnt', '/media', '/snap', '/root',
        '/dev/null', '/dev/zero', '/dev/random', '/dev/urandom', '/dev/tty', '/dev/console', '/dev/ptmx', '/dev/kmsg', '/dev/tty1', '/etc/hosts', '/etc/passwd', '/etc/group', '/etc/hostname', '/etc/resolv.conf', '/etc/os-release', '/etc/services', '/etc/fstab']);
      for (const pr of gather().procs) for (const f of pr.files) if (f.path && f.path.startsWith('/')) for (let p = f.path; p && p !== '/'; p = p.slice(0, p.lastIndexOf('/'))) known.add(p);
      if (sudo) known.add('/dev/pts/0');
      return known;
    };
    const inHome = (p) => p === home || p.startsWith(home + '/') || p === '/tmp' || p.startsWith('/tmp/');
    const stat = (p) => {
      let isDir;
      if (inHome(p)) {
        const k = xfer.statKind(p);
        if (!k) return { ok: false, err: 'No such file or directory' };
        isDir = k.type === 'd';
      } else {
        const ks = knownPaths();
        if (!ks.has(p)) return { ok: false, err: 'No such file or directory' };
        isDir = [...ks].some((x) => x.startsWith(p === '/' ? '/' : p + '/') && x !== p) || ['/root', '/opt', '/srv', '/mnt', '/media', '/snap', '/var/cache'].includes(p);
      }
      // 一般帳號進不去 /root（700）：stat 底下的東西是 Permission denied
      if (!sudo && p.startsWith('/root/')) return { ok: false, err: 'Permission denied' };
      const n = nodeOf(dev, p, mounts);
      return { ok: true, dir: isDir, dev: n.dev, ino: n.ino, chr: !!n.rdev, rdev: n.rdev };
    };
    const list = (dir, deep) => {
      const pre = dir === '/' ? '/' : dir + '/', out = [];
      const all = new Set([...knownPaths()].filter((x) => x.startsWith(pre)));
      for (const k of Object.keys(homeFiles(dev))) { const abs = k.startsWith('/') ? k : `${home}/${k}`; if (abs.startsWith(pre)) all.add(abs); }
      for (const x of [...all].sort()) if (deep || !x.slice(pre.length).includes('/')) out.push(x);
      return out;
    };
    const ctx = {
      euid: sudo ? 0 : 1000, user: USER, cwd, mounts, gather, pwName: (u) => acct.name(u), uidOf: (n) => acct.uidOf(n), name, resolve: (h) => resolve(h) || [], stat, list,
      strftime: (f) => strftime(f, deviceTime(st(), dev).ms, zone),
    };
    const r = lsofRun(words, ctx);
    for (const l of r.err) print(l, 'bad stderr');
    for (const t of r.hints || []) print('  ↳ ' + t, 'hint');
    // stdout 與 stderr 照寫出來的順序（沒有 passwd 的 UID 的警告夾在那一行前面）
    const emit = (ls) => { for (const l of ls) if (typeof l === 'string') print(l, 'pre stdout'); else print(l.err, 'bad stderr'); };
    emit(r.out);
    if (!sudo && !r.rep && r.code !== 0 && /(^|\s)-[a-zA-Z]*i/.test(words.slice(1).join(' ')) && !r.out.length && !r.err.length && !app.lsofRootTold) {
      app.lsofRootTold = true;
      print('  ↳ 一般帳號的 lsof 只看得到自己的程式開的 socket：root 與其他帳號的（sshd、nginx、systemd-resolved）讀不到 /proc/PID/fd，所以不列出來。全部的要 sudo lsof -i', 'hint');
    }
    if (!r.rep) { setCode(r.code); return null; }
    // -r / +r：印一次、印分隔線、等 t 秒（模擬時鐘）再找一次；+r 是找不到任何檔案就停，c<N> 是 N 次就停
    const rp = r.rep;
    let n = r.n, k = 1;
    if (app.paused && !piped()) print(`  ↳ 模擬時間暫停中：按上方的繼續，lsof 才會每 ${rp.t} 秒再找一次`, 'hint');
    for (;;) {
      if (rp.plus && !n) break;
      print(rp.marker(), 'pre stdout');
      if ((await sleepSim(rp.t)).aborted) return 'aborted';
      if (rp.count && k >= rp.count) break;
      known = null;
      const nx = r.again();
      for (const l of nx.err) print(l, 'bad stderr');
      emit(nx.out);
      n = nx.n; k += 1;
    }
    const f = r.finish();
    for (const l of f.out) print(l, 'pre stdout');
    setCode(f.code);
    return null;
  }
  /**
   * nmap 7.94SVN（ui/term-nmap.js）：探測是真的封包，照 nmap 的掃描引擎在模擬時鐘上一個一個送（時間暫停的時候掃描也停著）。
   * 名稱解析是 getaddrinfo（/etc/hosts、systemd-resolved）；反查是 nmap 自己的 DNS 用戶端：讀 /etc/resolv.conf（這裡是 systemd-resolved 的 uplink 模式，
   * 列的是上游的伺服器）直接問它們，所以 systemd-resolved 自己合成的名稱（_gateway、這台的名稱）查不到；/etc/hosts 裡的位址 nmap 先讀進快取，不問 DNS。
   * 伺服器沒有回應的話，nmap 等 4 + 4 + 5 秒才放棄（--system-dns 才走 getnameinfo）
   */
  /** rpcinfo、showmount（ui/term-rpc.js）：libtirpc 的用戶端照模擬時鐘等回應（UDP 每 15 秒重送、TCP 連不上等核心放棄） */
  async function rpcCmd(name, sudo, line) {
    const words = shellWords(line, shVars()).slice(sudo ? 1 : 0);
    const run = cmdRun(sudo, line), { resolve } = hostNames();
    let told = false;
    const code = await (name === 'showmount' ? showmountRun : rpcinfoRun)(words, {
      state: st, devId: dev.id, root: sudo, pid: run.pid, host: KHOST(), msNow: () => deviceTime(st(), dev).ms, resolve,
      sleepUntil: (t) => {
        const now = st().clock || 0;
        if (t <= now) return Promise.resolve({});
        if (app.paused && !told && !piped()) { told = true; print(`  ↳ 模擬時間暫停中：${name} 在等回應（逾時照模擬時鐘算），按上方的繼續才會往下數`, 'hint'); }
        return sleepSim(t - now);
      },
      out: (l) => print(l, 'pre stdout'), err: (l) => print(l, 'bad stderr'), hint: (t) => print('  ↳ ' + t, 'hint'),
    });
    if (code === 130) return 'aborted';
    setCode(code);
    return null;
  }
  async function nmapCmd(sudo, line, env) {
    const words = shellWords(line, shVars()).slice(sudo ? 1 : 0);
    cmdRun(sudo, line);
    const { resolve, synth4 } = hostNames();
    const zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(dev);
    const ERRNO = { 'No such file or directory': 2, 'Permission denied': 13, 'Is a directory': 21 };
    if (app.paused && !piped()) print('  ↳ 模擬時間暫停中：nmap 的探測照模擬時鐘送，按上方的繼續才會開始掃描', 'hint');
    const code = await nmapRun(words, {
      root: sudo, env, user: USER, state: st, devId: dev.id, tty: ttyFor(sudo),
      out: (l) => print(l, 'pre stdout'), err: (l) => print(l, 'bad stderr'), hint: (t) => print('  ↳ ' + t, 'hint'),
      msAt: (t) => deviceTime(st(), dev).ms + (t - (st().clock || 0)) * 1000,
      strftime: (f, ms) => strftime(f, ms, zone),
      sleepUntil: (t) => { const now = st().clock || 0; return t > now ? sleepSim(t - now) : Promise.resolve({}); },
      yieldUI: () => new Promise((r) => setTimeout(r, 0)),
      readFile: (p) => { const r = readFile(normPath(p, pwd())); return r.err ? { errno: `${r.err} (${ERRNO[r.err] || 2})` } : { text: (r.lines || []).join('\n') }; },
      resolve: (nm) => {
        const addrs = resolve(nm);
        if (addrs.length) return { addrs };
        return { addrs, eai: eaiAgain(resolveName(st(), dev.id, nm)) ? 'Temporary failure in name resolution' : 'Name or service not known' };
      },
      // nmap 的 DNS 用戶端：答得出來（或 NXDOMAIN）很快；上游連不到是 systemd-resolved 也問不到，nmap 等到逾時（4、4、5 秒）
      // nmap 的 DNS 用戶端問一台伺服器（一個 PTR 查詢、一個封包）：{ name, rcode（0、2 SERVFAIL、3 NXDOMAIN、5 REFUSED）, q（DNS 的內容）, ms } | { refused: true（ICMP 連接埠不通）, ms } | { fail: 'dead' }
      rdns: (ip, server) => {
        const r = dnsQuery(st(), dev.id, ptrName(ip >>> 0), 'PTR', 0, server);
        const ms = r.hops && r.hops.length ? rttSamples(st(), r, 1)[0] : 1;
        if (r.ok) return { name: r.records[0] ? String(r.records[0].value).replace(/\.$/, '') : null, rcode: 0, q: r.q, ms };
        if (r.server) return { name: null, rcode: r.servfail ? 2 : r.refused ? 5 : r.nodata ? 0 : 3, q: r.q, ms };
        return r.connRefused ? { refused: true, ms } : { fail: 'dead' };
      },
      // --system-dns：getnameinfo（和其他指令的 -r 一樣，經過 127.0.0.53）；問不到的話 glibc 等 5 秒、再試一次，一共 10 秒
      sysRdns: (ip) => {
        const n = ip >>> 0, sy = synth4(n);
        if (sy) return { name: sy.name, ms: 0.2 };
        const r = dnsQuery(st(), dev.id, ptrName(n), 'PTR');
        const ms = r.hops && r.hops.length ? rttSamples(st(), r, 1)[0] : 1;
        if (r.ok) return { name: r.records[0] ? String(r.records[0].value).replace(/\.$/, '') : null, ms };
        return r.server || r.connRefused || r.serverIp == null ? { name: null, ms } : { name: null, fail: 'dead', wait: 10 };
      },
      // -oN / -oG / -oS / -oX：照家目錄、/tmp 的規則寫（附加或清空）；回傳錯誤訊息
      writeFile: (p, lines, append) => xfer.writeText(p, lines, append),
    });
    if (code === 130) return 'aborted';
    setCode(code);
    return null;
  }
  /**
   * 這台主機的 getnameinfo / getaddrinfo（nsswitch.conf 是 hosts: files dns）：/etc/hosts 先；systemd-resolved 自己回答這台的名稱、_gateway、
   * _localdnsstub；其他的問 DNS（PTR、A、AAAA）。name({ v, n }) → 名稱或 null；resolve(名稱) → [{ v, n }…]
   */
  function hostNames() {
    const ETC4 = { '127.0.0.1': 'localhost', '127.0.1.1': HOST }, ETC6 = { '::1': 'ip6-localhost' };
    const own4 = new Set(dev.ifaces.filter((i) => i.rt && i.rt.ip != null).map((i) => fmtIp(i.rt.ip)));
    const gw4 = new Set(dev.ifaces.map((i) => i.rt && i.rt.gw).filter((x) => x != null).map((x) => fmtIp(x)));
    const ptr = (q) => { const r = dnsQuery(st(), dev.id, q, 'PTR'); return r.ok && r.records[0] ? String(r.records[0].value).replace(/\.$/, '') : null; };
    // 不必問 DNS 就知道的名稱：/etc/hosts（etc）與 systemd-resolved 自己合成的（這台的名稱、_gateway、_localdnsstub）
    const synth4 = (n) => {
      const t = fmtIp(n);
      if (ETC4[t]) return { name: ETC4[t], etc: true };
      if (own4.has(t)) return { name: KHOST() };
      if (gw4.has(t)) return { name: '_gateway' };
      if (t === '127.0.0.53') return { name: '_localdnsstub' };
      if (t === '127.0.0.54') return { name: '_localdnsproxy' };
      return null;
    };
    // -r：getnameinfo（systemd-resolved 自己回答這台的名稱、_gateway、_localdnsstub；其他的問 DNS 的 PTR）
    const name = (a) => {
      if (a.v === 4) {
        if (a.n === 0) return null;
        const sy = synth4(a.n);
        return sy ? sy.name : ptr(ptrName(a.n));
      }
      const t = fmtIp6(a.n);
      if (a.n === 0n) return null;
      if (ETC6[t]) return ETC6[t];
      return ptr([...a.n.toString(16).padStart(32, '0')].reverse().join('.') + '.ip6.arpa');
    };
    const resolve = (nm) => {
      const low = String(nm).toLowerCase();
      if (low === 'localhost') return [{ v: 4, n: 0x7f000001 }, { v: 6, n: 1n }];
      if (low === HOST.toLowerCase() || low === KHOST().toLowerCase()) return [{ v: 4, n: 0x7f000101 }];
      const out = [], r4 = resolveName(st(), dev.id, nm);
      if (r4.ok) out.push({ v: 4, n: r4.ip >>> 0 });
      if (st().v6) { const r6 = resolveName(st(), dev.id, nm, 0, { type: 'AAAA' }); if (r6.ok && r6.ip6 != null) out.push({ v: 6, n: r6.ip6 }); }
      return out;
    };
    return { name, resolve, synth4 };
  }
  function ssAfter(sudo, words, name, resolve, readF, line) {
    const run = cmdRun(sudo, line), pid = run.pid;
    const width = cols(), r = ssRun(words, { state: st(), dev, user: USER, root: sudo, cols: width, pid, cmd: run, readFile: readF, resolve, name });
    for (const l of r.out) print(l, 'pre stdout');
    for (const l of r.err) print(l, 'bad stderr');
    setCode(r.code);
    if (piped()) return;
    const told = (app.ssTold ||= {}), once = (k, t) => { if (!told[k]) { told[k] = true; print('  ↳ ' + t, 'hint'); } };
    const shown = r.shown || [];
    if (r.kill != null) once(sudo ? 'kill' : 'kill-u', sudo ? `-K 會把符合條件的 socket 強制關掉（核心送 RST 給對方，程式那邊收到 Connection reset），只印出真的關掉的那些。這個模擬不會替你關掉連線：${r.kill ? `符合的有 ${r.kill} 個，` : ''}要結束連線請從用戶端那一邊離開（exit、bye）`
      : r.kill ? '-K 要 CAP_NET_ADMIN：一般帳號叫核心關 socket 被拒絕（SOCK_DESTROY answers: Operation not permitted），ss 就改讀 /proc/net/tcp，把符合的照樣印出來 —— 看起來像關掉了，其實一個也沒關。要 sudo ss -K' : '-K 要 CAP_NET_ADMIN（sudo）。這一次沒有符合條件的 socket，所以什麼也沒做');
    else if (!sudo && /p/.test(words.filter((w) => /^-[^-]/.test(w)).join('')) && shown.some((s) => s.users && s.users.length && !s.users.some((u) => u.uid === 1000))) once('users', 'Process 欄是空的：ss 從 /proc/<pid>/fd 找哪個程式拿著這個 socket，一般帳號只看得到自己的程式（root 的、www-data 的都看不到）。sudo ss -tlnp 才看得到每個埠是哪個程式在聽');
    else if (sudo && shown.some((s) => s.local && s.local.port === 22 && s.st === 'LISTEN' && s.users && s.users.length === 1 && s.users[0].comm === 'systemd')) once('sock', '22 埠是 systemd 在聽（ssh.socket）：Ubuntu 24.04 的 sshd 用 socket activation，第一條連線進來 systemd 才把 sshd 叫起來，把這個 socket 交給它（之後兩個都拿著，ss -p 會看到 sshd 與 systemd）');
    // 畫面比一行的內容窄：ss 照 render_calc_width 把放不下的欄位換到下一行（真的終端機也是這樣）
    const flags = words.filter((w) => /^-[^-]/.test(w)).join('');
    if (width && width < 100 && !/[mi]/.test(flags) && r.out.length > shown.length + 1) once('narrow', `畫面只有 ${width} 個字寬：ss 輸出到終端機時照畫面的寬度排，一行放不下的欄位就換到下一行（真的終端機也一樣）。把右邊的面板拉寬，或接到管線（ss -tln | cat）就是不管寬度的緊密格式`);
    if (shown.some((s) => s.db === 'tcp' && s.st === 'LISTEN') && synFloodOn(st(), dev).length)
      once('syn', 'LISTEN 的 Recv-Q 是「已經完成三向交握、等程式 accept() 接走」的連線，Send-Q 是它的上限（backlog）。SYN flood 塞的是另一個佇列：半開連線（SYN-RECV），ss -tn 預設不列，要 ss -tn state syn-recv（ss -tn state syn-recv | wc -l 數有幾筆）；nstat 看得到被丟掉或改發 SYN cookie 的次數');
  }
  /**
   * iptables 1.8.10（nf_tables）的那一家：iptables、ip6tables、iptables-save、iptables-restore …（ui/term-iptables.js）。
   * words 是 argv（argv[0] 是打的那個名字）；stdin 是管線、< 檔案給的那幾行（沒有是 null）。回傳 { out, err, hints, code }
   */
  function iptRun(sudo, words, stdin) {
    const { name, resolve } = hostNames(), env = envOf(bashOf(), pwd(), null), zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(dev);
    // /etc/iptables 不存在（Ubuntu 沒有裝 iptables-persistent）；其他的照家目錄、/tmp 的規則
    const noDir = (p) => /^\/etc\/iptables\//.test(normPath(p, pwd()));
    const r = xtablesRun(words, {
      dev, state: st(), root: sudo,
      ctime: () => strftime('%a %b %e %H:%M:%S %Y', deviceTime(st(), dev).ms, zone),
      rname: (s, v6) => name(v6 ? { v: 6, n: parseIp6(s) } : { v: 4, n: parseIp(s) >>> 0 }),
      fwd: (nm, v6) => resolve(nm).filter((a) => a.v === (v6 ? 6 : 4)).map((a) => (v6 ? fmtIp6(a.n) : fmtIp(a.n))),
      readFile: (p) => (noDir(p) ? { err: 'No such file or directory' } : readFile(p)),
      writeFile: (p, lines) => (noDir(p) ? 'No such file or directory' : xfer.writeText(p, lines, false)),
      stdin,
    });
    const out = [], err = [], hints = [];
    for (const l of r.lines) (l.h ? hints : l.e ? err : out).push(l.t);
    if (r.changed) ctx.commit(false); // 不重畫面板：重畫的話這個終端機接下來印的東西要等下一次 draw 才看得到（例如回答 y 之後的 Rule deleted）
    const prog = String(words[0] || '').replace(/^.*\//, ''), told = (app.iptTold ||= {});
    const once = (k, t) => { if (!told[k]) { told[k] = true; hints.push('  ↳ ' + t); } };
    if (!sudo && r.code === 4 && err.some((e) => /you must be root/.test(e))) once('root', `${prog} 要和核心的 nf_tables 說話，那要 CAP_NET_ADMIN：一般帳號連讀規則都不行（列出來也一樣）。前面加 sudo`);
    if (words.slice(1).some((w) => /^\/etc\/iptables\//.test(w)) && err.some((e) => /No such file or directory/.test(e)))
      once('persist', '/etc/iptables 不存在：Ubuntu 24.04 沒有預設裝 iptables-persistent（netfilter-persistent），開機不會自己載入規則。iptables 改的規則只在記憶體裡，重新開機就不見了；要保存可以先 iptables-save > ~/rules.v4');
    return { out, err, hints, code: r.code, seq: r.lines.filter((l) => !l.h) };
  }
  /** 終端機上打的 iptables 那一家（不在管線右邊的） */
  /** 直接印在終端機上：stdout 與 stderr 都接著 tty，照程式寫出來的先後（nft 的 # Warning 寫在 stderr、在表格前面），說明放最後 */
  function showSeq(r) {
    for (const l of r.seq) print(l.t, l.e ? 'bad stderr' : 'pre stdout');
    for (const l of r.hints) print(l, 'hint');
  }
  function iptCmd(sudo, line) {
    const words = shellWords(line, shVars()).slice(sudo ? 1 : 0), stdin = iptStdin;
    iptStdin = null;
    const r = iptRun(sudo, words, stdin);
    showSeq(r);
    setCode(r.code);
  }
  /**
   * nftables 1.0.9 的 nft（ui/term-nft.js）。words 是 argv；stdin 是管線、< 檔案給的那幾行（-f - 才讀）。回傳 { out, err, hints, code }
   */
  function nftRun(sudo, words, stdin) {
    const { resolve } = hostNames();
    // 介面的號碼和 ip link 一樣：lo 是 1，接著是網路卡、docker0、veth
    const ifs = ['lo', ...dev.ifaces.map((i) => i.id)];
    if (dev.docker) { ifs.push('docker0'); for (const x of dev.docker.containers.filter((y) => y.state === 'running')) ifs.push(`veth${x.id.slice(1, 8)}`); }
    const DIR = /^\/(etc|usr|usr\/sbin|usr\/bin|usr\/share|tmp|home|var|root|run|proc|sys|dev|opt|srv|mnt|boot|lib)?\/?$/;
    const r = nftMain(words, {
      dev, root: sudo,
      fwd: (nm, v6) => resolve(nm).filter((a) => a.v === (v6 ? 6 : 4)).map((a) => (v6 ? fmtIp6(a.n) : fmtIp(a.n))),
      readFile: (p) => { const q = normPath(p, pwd()); return DIR.test(q) ? { err: 'Is a directory' } : readFile(q); },
      stdin, ifIndex: (nm) => ifs.indexOf(nm) + 1, ifName: (n) => ifs[n - 1] || null, serv: (port, proto) => servName(port, proto),
    });
    const out = [], err = [], hints = [];
    for (const l of r.lines) (l.h ? hints : l.e ? err : out).push(l.t);
    if (r.changed) ctx.commit(false); // 不重畫面板：重畫的話這個終端機接下來印的東西要等下一次 draw 才看得到（例如回答 y 之後的 Rule deleted）
    const told = (app.iptTold ||= {});
    const once = (k, t) => { if (!told[k]) { told[k] = true; hints.push('  ↳ ' + t); } };
    if (!sudo && err.some((e) => /you must be root|Operation not permitted/.test(e))) once('nft-root', 'nft 要和核心的 nf_tables 說話（netlink），那要 CAP_NET_ADMIN：一般帳號連列出規則都不行。前面加 sudo');
    if (err.some((e) => /is managed by iptables-nft/.test(e))) once('nft-xt', '這張表是 iptables（ufw、docker 也是用它）建的：iptables 1.8.10 把規則寫進核心的 nf_tables，nft 看得到，只是 -m conntrack、-j LOG 這些擴充模組在核心裡是「xt」運算式，nft 用 iptables 的翻譯印出來。要改它請用 iptables，nft 改了 iptables 會讀不懂');
    if (r.rules) once('nft-persist', 'nft 改的規則只在記憶體裡：重新開機就不見了。要開機時自動載入，寫進 /etc/nftables.conf 再 sudo systemctl enable nftables（Ubuntu 24.04 預設沒有啟用這個服務）');
    return { out, err, hints, code: r.code, seq: r.lines.filter((l) => !l.h) };
  }
  /** 終端機上打的 nft（不在管線右邊的） */
  function nftCmd(sudo, line) {
    const words = shellWords(line, shVars()).slice(sudo ? 1 : 0), stdin = iptStdin;
    iptStdin = null;
    const r = nftRun(sudo, words, stdin);
    showSeq(r);
    setCode(r.code);
  }
  /**
   * ufw 0.36.2（ui/term-ufw.js）。words 是 argv；stdin 是管線、< 檔案給的那幾行（問 y|n 的時候讀第一行；沒有是 null）；
   * answer 是在終端機上回答的那一行。回傳 { out, err, hints, code, ask }
   */
  function ufwRun(sudo, words, stdin, answer) {
    const env = envOf(bashOf(), pwd(), null), zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(dev);
    const was = ufwPortOpen(dev, 22);
    const r = ufwMain(words, {
      dev, state: st(), root: sudo, stdin, answer,
      // ufw reset 的備份檔名：time.strftime('%Y%m%d_%H%M%S')（主機的時區）
      stamp: () => strftime('%Y%m%d_%H%M%S', deviceTime(st(), dev).ms, zone),
      listen: ufwListen,
    });
    const out = [], err = [], hints = [];
    for (const l of r.lines) (l.h ? hints : l.e ? err : out).push(l.t);
    if (r.changed) ctx.commit(false); // 不重畫面板：重畫的話這個終端機接下來印的東西要等下一次 draw 才看得到（例如回答 y 之後的 Rule deleted）
    const told = (app.iptTold ||= {});
    const once = (k, t) => { if (!told[k]) { told[k] = true; hints.push('  ↳ ' + t); } };
    const act = words.slice(1).filter((w) => !/^-/.test(w));
    if (!sudo && err.some((e) => /You need to be root/.test(e))) once('ufw-root', 'ufw 要讀寫 /etc/ufw 底下的規則檔、呼叫 iptables 改核心的規則：要 root。前面加 sudo（ufw version、ufw help 不用）');
    if (r.code === 0 && !r.ask && !words.includes('--dry-run')) {
      const now = ufwPortOpen(dev, 22);
      // 啟用之後（或刪掉規則之後）在聽的 sshd 被擋：別的電腦 ssh 不進來
      if (now === false && was !== false && daemonsOf(dev).includes('sshd'))
        once('ufw-ssh', 'ufw 現在擋下連進來的新連線（Default: deny (incoming)），這台的 sshd 在聽 22/tcp，卻沒有放行它的規則 —— 別台電腦已經 ssh 不進來了。真的伺服器上這一步最常把自己鎖在外面（用 ssh 連進去啟用的話，ufw 會先問 Command may disrupt existing ssh connections）。要放行：sudo ufw allow OpenSSH（或 sudo ufw allow 22/tcp）');
      if (act[0] === 'enable') once('ufw-ipt', 'ufw 自己不碰核心：它照 /etc/ufw 的 before.rules、user.rules、after.rules 用 iptables-restore 建了一整套 ufw-* 的鏈。sudo iptables -S 看得到每一條（ufw allow 的規則在 ufw-user-input），sudo nft list ruleset 看得到同一份');
      if (dev.docker && ['enable', 'allow', 'deny', 'reject', 'limit'].includes(act[0]))
        once('ufw-docker', 'Docker 發佈的連接埠（docker run -p）不受 ufw 管：封包在 nat 表的 PREROUTING 就被 DNAT 給容器，走 FORWARD（dockerd 的 DOCKER-USER、DOCKER-FORWARD 這幾條排在 ufw 的前面），不經過 ufw-user-input —— ufw deny 擋不住它。要擋容器的埠，規則加在 DOCKER-USER 鏈');
    }
    return { out, err, hints, code: r.code, ask: r.ask, seq: r.lines.filter((l) => !l.h) };
  }
  /** ufw show listening：/proc/net/tcp、udp（與 tcp6、udp6）裡的 socket，與 /proc/net/dev、/proc/net/if_inet6 的位址 */
  function ufwListen() {
    const { socks } = hostSockets(st(), dev, { user: USER });
    const tab = procTable(st(), dev, { user: USER });
    // /proc/<pid>/exe 的檔名：/proc 照字串排序一個一個看，同一個 socket（systemd 的 ssh.socket 與 sshd 都拿著）後面的蓋掉前面的
    const exeOf = (users) => {
      if (!users || !users.length) return '-';
      const u = users.slice().sort((a, b) => (String(a.pid) < String(b.pid) ? -1 : String(a.pid) > String(b.pid) ? 1 : 0)).pop();
      const p = tab.list.find((q) => q.pid === u.pid), first = String((p && p.cmd) || '').split(' ')[0];
      const exe = first.startsWith('/') ? first.replace(/^.*\//, '') : (p ? p.comm : u.comm);
      return exe === 'python3' ? 'python3.12' : exe === 'init' ? 'systemd' : exe; // 符號連結：python3 → python3.12、/sbin/init → systemd
    };
    const list = socks.filter((x) => (x.db === 'tcp' && x.st === 'LISTEN') || x.db === 'udp').sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0))
      .map((x) => ({ proto: x.db + (x.fam === 'inet6' ? '6' : ''), addr: x.local.text, port: x.local.port, exe: exeOf(x.users) }));
    const ifs = [{ name: 'lo', v4: '127.0.0.1', v6: [{ ip: '::1', bits: 128 }] }];
    for (const i of dev.ifaces) {
      const rt = i.rt || {}, v6 = rt.v6 && rt.v6.ll != null ? rt.v6 : null;
      ifs.push({ name: i.id, v4: rt.ip != null ? fmtIp(rt.ip) : null, v6: v6 ? [...addrs6(v6).map((a) => ({ ip: fmtIp6(a.ip), bits: a.bits })), { ip: fmtIp6(v6.ll), bits: 64 }] : [] });
    }
    if (dev.docker) ifs.push({ name: 'docker0', v4: '172.17.0.1', v6: [] });
    return { socks: list, ifs };
  }
  function ufwShow(r) { showSeq(r); }
  /** 終端機上打的 ufw（不在管線右邊的）：要問 y|n 的話，下一行輸入是回答 */
  function ufwCmd(sudo, line) {
    const words = shellWords(line, shVars()).slice(sudo ? 1 : 0), stdin = iptStdin;
    iptStdin = null;
    const r = ufwRun(sudo, words, stdin);
    ufwShow(r);
    if (r.ask) { (app.ufwAsk ||= {})[dev.id] = { words, sudo, prompt: r.ask.prompt }; return; }
    setCode(r.code);
  }
  /** 回答 ufw 的問題：同一個指令帶著回答重新跑一次（問題之前的已經印過了） */
  function ufwAnswer(line) {
    const q = app.ufwAsk[dev.id];
    delete app.ufwAsk[dev.id];
    const r = ufwRun(q.sudo, q.words, null, line);
    ufwShow(r);
    setCode(r.code);
  }
  function tcpdumpCmd(sudo, line, e, piped) {
    const words = shellWords(line, shVars()).slice(sudo ? 2 : 1);
    const ctrs = dev.docker ? dev.docker.containers.filter((x) => x.state === 'running') : [];
    // 網路卡：ifindex 和 ip link 一樣（1 是 lo）。網路線沒接上的是 Up 但不是 Running（NO-CARRIER）
    const ifs = [{ name: 'lo', idx: 1, up: true, running: true, loop: true, ports: [],
      note: 'lo 上的流量（連到 127.0.0.1 或這台自己的服務、問 systemd-resolved 的 127.0.0.53）這個模擬沒有記錄：這裡什麼都抓不到' }];
    let n = 1;
    for (const i of dev.ifaces) {
      const up = !!(i.rt || {}).link;
      ifs.push({ name: i.id, idx: ++n, up: true, running: up, connected: up, wireless: i.bind.t === 'wlan', ports: [i.bind.port, i.id].filter((x) => x != null), iface: i });
    }
    if (dev.docker) {
      const note = '容器之間、容器和這台主機之間的流量（docker0 與 veth 上的）這個模擬沒有記錄：要看進出這台主機的封包，抓 eth0';
      ifs.push({ name: 'docker0', idx: ++n, up: true, running: ctrs.length > 0, connected: ctrs.length > 0, ports: [], note });
      for (const x of ctrs) ifs.push({ name: `veth${x.id.slice(1, 8)}`, idx: ++n, up: true, running: true, connected: true, ports: [], note });
    }
    // 名稱（沒有 -n 的時候 tcpdump 每個位址都用 gethostbyaddr 反查；nsswitch.conf 是 hosts: files dns）：
    // /etc/hosts 先；systemd-resolved 自己回答這台的位址（主機名稱）、預設閘道（_gateway）與 127.0.0.53（_localdnsstub）；其他的送 PTR 給 DNS 伺服器（查詢本身也會被抓到）
    const own4 = new Set([...dev.ifaces.filter((i) => i.rt && i.rt.ip != null).map((i) => fmtIp(i.rt.ip)), ...(dev.docker ? ['172.17.0.1'] : [])]);
    const gw4 = new Set(dev.ifaces.map((i) => i.rt && i.rt.gw).filter((x) => x != null).map((x) => fmtIp(x)));
    const own6 = new Set(dev.ifaces.flatMap((i) => (i.rt && i.rt.v6 && i.rt.v6.ll != null ? [fmtIp6(i.rt.v6.ll), ...addrs6(i.rt.v6).map((a) => fmtIp6(a.ip))] : [])));
    const gw6 = new Set(dev.ifaces.map((i) => i.rt && i.rt.v6 && i.rt.v6.gw).filter((x) => x != null).map((x) => fmtIp6(x)));
    const ETC4 = { '127.0.0.1': 'localhost', '127.0.1.1': HOST }, ETC6 = { '::1': 'ip6-localhost', 'fe00::': 'ip6-localnet', 'ff00::': 'ip6-mcastprefix', 'ff02::1': 'ip6-allnodes', 'ff02::2': 'ip6-allrouters' };
    const ptr = (qname) => { const r = dnsQuery(st(), dev.id, qname, 'PTR'); return r.ok && r.records[0] ? String(r.records[0].value).replace(/\.$/, '') : null; };
    const name4 = (ip) => {
      if (ETC4[ip]) return ETC4[ip];
      if (own4.has(ip)) return KHOST();
      if (gw4.has(ip)) return '_gateway';
      if (ip === '127.0.0.53') return '_localdnsstub';
      if (ip === '127.0.0.54') return '_localdnsproxy';
      const x = parseIp(ip);
      return x == null ? null : ptr(ptrName(x));
    };
    const name6 = (ip) => {
      const b = parseIp6(ip);
      if (b == null) return null;
      const t = fmtIp6(b);
      if (ETC6[t]) return ETC6[t];
      if (own6.has(t)) return KHOST();
      if (gw6.has(t)) return '_gateway';
      return ptr([...b.toString(16).padStart(32, '0')].reverse().join('.') + '.ip6.arpa');
    };
    // 過濾式裡的名稱（pcap_nametoaddrinfo = getaddrinfo）：/etc/hosts 先（這台的名稱是 127.0.1.1），再問 DNS 的 A 與 AAAA
    const hosts = (nm) => {
      const low = String(nm).toLowerCase(), etc = [...Object.entries(ETC4).map(([ip, x]) => ({ v6: false, ip, x })), ...Object.entries(ETC6).map(([ip, x]) => ({ v6: true, ip, x }))];
      const hit = etc.filter((h) => h.x.toLowerCase() === low || (low === 'ip6-loopback' && h.ip === '::1'));
      if (hit.length) return hit.map(({ v6, ip }) => ({ v6, ip }));
      const out = [], r4 = resolveName(st(), dev.id, nm);
      if (r4.ok) out.push({ v6: false, ip: fmtIp(r4.ip) });
      if (st().v6) { const r6 = resolveName(st(), dev.id, nm, 0, { type: 'AAAA' }); if (r6.ok && r6.ip6 != null) out.push({ v6: true, ip: fmtIp6(r6.ip6) }); }
      return out;
    };
    const mask = (name) => { const x = ifs.find((i) => i.name === name), rt = x && x.iface && x.iface.rt; return rt && rt.ip != null ? maskOf(rt.bits) : null; };
    const skew = hostSkew(st(), dev);
    const zone = e.TZ != null ? tzEnv(e.TZ) : hostZone(dev);
    const told = (app.tdTold ||= new Set());
    const r = tcpdumpStart({
      argv: words, root: sudo, print, setCode, piped: !!piped, clock: st().clock || 0, skew, ifs, hosts, mask, name4, name6,
      hint: (k, t) => { if (!told.has(k)) { told.add(k); print(t, 'hint'); } },
      readText: (p) => readFile(p), readPcap: (p) => xfer.pcapRead(p), pcapWrite: (p, f) => xfer.pcapWrite(p, f),
      unixOf: (clk, raw) => SIM_EPOCH / 1000 + clk + (raw ? 0 : skew), tzOff: zone.at(SIM_EPOCH + (st().clock || 0) * 1000).off,
    });
    if (!r) return;
    const job = r.job;
    // -w 的檔案：每一輪看寫進去多少了（stdio 的緩衝區滿了才真的寫）；結束的時候全部寫出去
    job.save = (file) => { if (file) xfer.pcapWrite(job.w, file); };
    setTap(st(), dev.id, true);
    (app.jobs ||= {})[dev.id] = job;
    if (app.paused) print('  ↳ 模擬時間暫停中：按上方的繼續，網路上才會有封包', 'hint');
  }
  function ethtool(args, sudo) {
    if (args[0] === '-P' || args[0] === '--show-permaddr') {
      const pi = args[1] && ifOf(args[1]);
      if (!pi) { print('ethtool: bad command line argument(s)', 'bad'); print('  ↳ 用法：ethtool -P eth0', 'hint'); return; }
      print(`Permanent address: ${permMac(pi)}`, 'pre');
      if (pi.hwaddr) print(`  ↳ 現在用的是 ${pi.hwaddr}（ip link set 改的）。sudo ip link set dev ${pi.id} address ${permMac(pi)} 改回來`, 'hint');
      return;
    }
    // FEC：ethtool --show-fec <網路卡>、sudo ethtool --set-fec <網路卡> encoding auto | off | rs | baser
    if (args[0] === '--show-fec' || args[0] === '--set-fec') {
      const fi = args[1] && ifOf(args[1]);
      if (!args[1]) { print('ethtool: bad command line argument(s)', 'bad'); print('  ↳ 用法：ethtool --show-fec rdma1、sudo ethtool --set-fec rdma1 encoding rs', 'hint'); return; }
      if (!fi || !fi.bind.port) { print('netlink error: no device matches name (offset 24)', 'bad'); print('netlink error: No such device', 'bad'); return; }
      const pp = dev.ports.find((q) => q.id === fi.bind.port), sp = pp ? portSpeed(dev, pp) : 0;
      if (!fecApplies(sp)) { print('netlink error: Operation not supported', 'bad'); print(`  ↳ ${fi.id} 是 ${sp >= 1000 ? sp / 1000 + 'G' : sp + 'M'} 的網路卡：10G 以下沒有 FEC`, 'hint'); return; }
      if (args[0] === '--set-fec') {
        const v = (args[args.indexOf('encoding') + 1] || '').toLowerCase();
        if (args.indexOf('encoding') < 0 || !(v in FEC_HOST)) { print('ethtool: bad command line argument(s)', 'bad'); print('  ↳ 用法：sudo ethtool --set-fec ' + fi.id + ' encoding auto | off | rs | baser', 'hint'); return; }
        if (!sudo) { print('netlink error: Operation not permitted', 'bad'); print('  ↳ 改網路卡的設定要 root：前面加 sudo', 'hint'); return; }
        if (v === 'baser' && sp >= 100000) { print('netlink error: Invalid argument', 'bad'); print('  ↳ BaseR（FC-FEC）是 25G / 50G 用的：100G 用 rs', 'hint'); return; }
        if (v === 'auto') delete fi.fec; else fi.fec = v;
        ctx.commit(false);
        return;
      }
      const li2 = linkInfo(st(), dev.id, fi.bind.port), act = fecOper(dev, fi.bind.port, li2 && !li2.down ? li2.speed : sp), cfgd = fi.fec || 'auto';
      const nm = { auto: 'Auto', off: 'Off', rs: 'RS', baser: 'BaseR' }, an = { rs: 'RS', fc: 'BaseR', off: 'Off' };
      print(`FEC parameters for ${fi.id}:`, 'pre');
      print(`Supported/Configured FEC encodings: ${nm[cfgd]}`, 'pre');
      print(`Active FEC encoding: ${li2 && !li2.down ? an[act] : 'None'}`, li2 && li2.down ? 'warn' : 'pre');
      if (li2 && li2.fec) print('  ↳ ' + li2.down, 'hint');
      else print('  ↳ RS 是 RS-FEC（100G 預設）、BaseR 是 FC-FEC（25G 預設）。兩端要用同一種：對面是交換器的話，看它的 show interface fec', 'hint');
      return;
    }
    const S = args.includes('-S') || args.includes('--statistics'), name = args.find((a) => !a.startsWith('-')), i = name && ifOf(name);
    if (!name) { print('ethtool: bad command line argument(s)', 'bad'); print('  ↳ 用法：ethtool eth0（速率、雙工、有沒有連線）、ethtool -S eth0（收送與錯誤的計數器）', 'hint'); return; }
    if (!i) { print('netlink error: no device matches name (offset 24)', 'bad'); print('netlink error: No such device', 'bad'); return; }
    const p = i.bind.port, up = !!(i.rt && i.rt.link);
    if (!p) { print(`Settings for ${i.id}:`, 'pre'); print(`\tLink detected: ${up ? 'yes' : 'no'}`, up ? 'pre' : 'warn'); return; }
    if (S) {
      const x = counters(st(), dev.id, p);
      print('NIC statistics:', 'pre');
      for (const [k, v] of [['rx_packets', x.ip], ['tx_packets', x.op], ['rx_bytes', x.ib], ['tx_bytes', x.ob], ['rx_broadcast', x.ibc], ['rx_multicast', x.imc], ['tx_broadcast', x.obc], ['tx_multicast', x.omc],
        ['rx_crc_errors', x.crc], ['rx_short_length_errors', x.runts], ['rx_long_length_errors', x.giants || 0], ['tx_window_errors', x.late], ['collisions', x.coll || 0]]) print(`     ${k}: ${v}`, v && /error|collision/.test(k) ? 'bad' : 'pre');
      for (const [k, v] of rdmaEthtoolLines(st(), dev, i)) print(`     ${k}: ${v}`, 'pre');
      if (x.crc || x.runts) print('  ↳ rx_crc_errors / rx_short_length_errors：收到的訊框是壞的 — 線材、水晶頭、光功率，或對面是半雙工撞出來的碎片', 'hint');
      if (x.late) print('  ↳ tx_window_errors 是 late collision：這一端是半雙工，卻在訊框送到一半之後才撞到 — 雙工不一致的典型症狀', 'hint');
      if (x.giants) print('  ↳ rx_long_length_errors：收到比網卡的 MTU 還大的訊框（對面開了 Jumbo Frame，這台沒有）', 'hint');
      return;
    }
    const li = linkInfo(st(), dev.id, p), ok = up && li && !li.down;
    const port = (dev.ports.find((q) => q.id === p) || {}).media, tp = !port || port === 'rj45';
    print(`Settings for ${i.id}:`, 'pre');
    print(`\tSupported ports: [ ${tp ? 'TP' : 'FIBRE'} ]`, 'pre');
    if (tp) { print('\tSupported link modes:   10baseT/Half 10baseT/Full', 'pre'); print('\t                        100baseT/Half 100baseT/Full', 'pre'); print('\t                        1000baseT/Full', 'pre'); }
    print(`\tSupports auto-negotiation: ${tp ? 'Yes' : 'No'}`, 'pre');
    print(`\tSpeed: ${ok ? li.speed + 'Mb/s' : 'Unknown!'}`, 'pre');
    print(`\tDuplex: ${ok ? (li.duplex === 'half' ? 'Half' : 'Full') : 'Unknown! (255)'}`, ok && li.duplex === 'half' ? 'warn' : 'pre');
    print(`\tAuto-negotiation: ${tp ? 'on' : 'off'}`, 'pre');
    print(`\tPort: ${tp ? 'Twisted Pair' : port === 'virt' ? 'Other' : 'FIBRE'}`, 'pre');
    print(`\tLink detected: ${ok ? 'yes' : 'no'}`, ok ? 'pre' : 'warn');
    if (ok && li.mismatch) print(`  ↳ 雙工不一致：這一端是${li.duplex === 'half' ? '半' : '全'}雙工，對面是${li.peerDuplex === 'half' ? '半' : '全'}雙工。會通但又慢又不穩（一端寫死、一端自動協商最常發生）`, 'hint');
    if (ok && li.downshift) print(`  ↳ 兩端都支援更快的速率，卻只協商到 ${li.speed}Mb/s：網路線有線對斷了（1000BASE-T 要四對線都正常）`, 'hint');
    if (!ok && li && li.down) print('  ↳ ' + li.down, 'hint');
  }

  /** systemd-resolved：status（用哪幾台 DNS）、query（經過快取查詢）、show-cache、flush-caches */
  function resolvectl(args, line) {
    const sub = (args[0] || 'status').toLowerCase().replace(/^--/, '');
    if (sub === 'status') {
      print('Global', 'pre');
      print('         Protocols: -LLMNR -mDNS -DNSOverTLS DNSSEC=no/unsupported', 'pre');
      print('  resolv.conf mode: uplink', 'pre');
      dev.ifaces.forEach((i, k) => {
        const d = dnsOf(i), on = d.length && i.rt && i.rt.link;
        print('');
        print(`Link ${k + 2} (${i.id})`, 'pre');
        print(`    Current Scopes: ${on ? 'DNS' : 'none'}`, 'pre');
        print('         Protocols: +DefaultRoute -LLMNR -mDNS -DNSOverTLS DNSSEC=no/unsupported', 'pre');
        if (on) { print(`Current DNS Server: ${d[0]}`, 'pre'); print(`       DNS Servers: ${d.join(' ')}`, 'pre'); }
      });
      if (!dev.ifaces.some((i) => dnsOf(i).length)) print('  ↳ 沒有任何 DNS 伺服器：用名稱連線都會失敗（用 IP 還是通）', 'hint');
    } else if (sub === 'flush-caches') cacheFlush(st(), dev);
    else if (sub === 'show-cache') {
      const rows = cacheRows(st(), dev), i0 = dev.ifaces.find((i) => i.rt && i.rt.link && i.rt.ip != null) || dev.ifaces[0];
      print(`Scope protocol=dns ifindex=${dev.ifaces.indexOf(i0) + 2} ifname=${i0 ? i0.id : 'eth0'}`, 'pre');
      for (const r of rows) {
        print(`${r.name} IN ${r.ip6 != null ? 'AAAA' : 'A'} ${r.ip6 != null ? fmtIp6(r.ip6) : fmtIp(r.ip)}`, 'ok');
        print(`  ↳ 還有 ${r.left} 秒到期${r.alias ? `（經由別名 ${r.alias}）` : ''}`, 'dim');
      }
      if (!rows.length) print('  ↳ 快取是空的：查過的名稱會照 TTL 記在這裡，到期之前不會再問伺服器', 'hint');
    } else if (sub === 'query') {
      const name = args.find((a, k) => k > 0 && !a.startsWith('-'));
      if (!name) { print('用法：resolvectl query <網域>', 'warn'); return; }
      const r = resolveName(st(), dev.id, name);
      app.showTrace(`${dev.name}> ${line}`, r.log, r.hops, r);
      if (!r.ok) { print(`${name}: resolve call failed: ${r.nodata ? `Name '${name}' does not have any RR of the requested type` : /NXDOMAIN|找不到/.test(r.reason || '') ? `Name '${name}' not found` : r.servfail || r.refused ? `Could not resolve '${name}', server or network returned error ${r.refused ? 'REFUSED' : 'SERVFAIL'}` : 'All attempts to contact name servers or networks failed'}`, 'bad'); print('  ↳ ' + r.reason, 'hint'); return; }
      const i0 = dev.ifaces.find((i) => i.rt && i.rt.link && i.rt.ip != null) || dev.ifaces[0];
      print(`${name}: ${fmtIp(r.ip)}${' '.repeat(Math.max(1, 32 - name.length - fmtIp(r.ip).length))}-- link: ${i0 ? i0.id : 'eth0'}`, 'ok');
      print('');
      print(`-- Information acquired via protocol DNS in ${r.cached ? '1.2' : '14.6'}ms.`, 'pre');
      print(`-- Data from: ${r.cached ? 'cache' : 'network'}`, 'pre');
    } else print('用法：resolvectl status | query <網域> | show-cache | flush-caches', 'warn');
  }

  /**
   * dhcpcd 10.0.6（ui/term-dhcpcd.js）：Ubuntu 24.04 手動向 DHCP、RA、DHCPv6 要位址的程式。
   * 先照 pidfile 送訊號（-n / -N / -k / -x），再找控制 socket，都沒有才自己開始（root 才行）；
   * 要到第一個能用的位址才回到提示字元，之後背景的 manager 寫的只進 journal（state.dyn.dhcpcd[設備] 記著還在跑的）
   */
  async function dhcpcdCmd(sudo, line) {
    const words = shellWords(line, shVars()).slice(sudo ? 2 : 1);
    const out = (l) => print(l, 'pre stdout');
    const say = (m, p = 6) => print(m, p <= 3 ? 'bad stderr' : p === 4 ? 'warn stderr' : 'pre stderr');
    // --help / --version 只看第一個參數（main 的最前面）
    if (words[0] === '--help') { DHCPCD_USAGE.forEach(out); setCode(0); return; }
    if (words[0] === '--version') { DHCPCD_VERSION.forEach(out); setCode(0); return; }
    const r = dhcpcdParse(words), o = r.o;
    if (r.err || r.bad) { if (r.err) print(r.err, 'bad stderr'); else say(r.bad, 3); DHCPCD_USAGE.forEach(out); setCode(1); return; }
    const t0 = st().clock || 0;
    // 每次都從 st() 拿（存檔、復原之後狀態的物件會換掉）
    const B = () => ((st().dyn.dhcpcd ||= {})[dev.id] ||= {});
    // 租約檔（/var/lib/dhcpcd/eth0.lease）：在跑的 dhcpcd 拿到、續約就寫一次；歸還、過期、被伺服器拒絕才刪掉
    const file = () => (B().file ||= {});
    const syncLease = (rec, until = st().clock || 0) => leaseSync(file(), rec, until, (n, f) => { const i = ifOf(n), l = rec.lease[n]; return !!(l && i && i.rt && i.rt.src === 'dhcp' && !i.rt.held && i.rt.ip === f.ip); });
    // /run 是 tmpfs：重新開機之後沒有在跑的 dhcpcd，/run/dhcpcd 也不見了（/var/lib/dhcpcd 的 DUID 與租約檔還在）
    const boot = bootOf(st(), dev.id);
    if (B().boot !== boot) {
      const c = (st().dyn.clk || {})[dev.id] || {}, last = [...(c.hist || []), c.prev].find((x) => x && x.b === B().boot);
      for (const rec of Object.values(B().d || {})) syncLease(rec, last ? last.end : boot ?? t0);
      Object.assign(B(), { boot, run: false, d: {}, left: {} });
    }
    const R = () => B().d, key = keyOf(o, r.ifs), manager = r.ifs.length !== 1;
    if (o.pidfile) { out(pidPath(key)); setCode(0); return; }
    if (o.test) { print('  ↳ 模擬沒有做 -T（測試模式：要一次位址、把變數交給 hook，不改網卡）', 'hint'); setCode(1); return; }
    const J = (pid, m, p = 6, t, v4) => jrAdd(st(), dev.id, { k: 'msg', id: 'dhcpcd', ...(v4 ? { v4 } : {}), pid, comm: 'dhcpcd', exe: '/usr/sbin/dhcpcd', unit: 'session-1.scope', p, tr: 'syslog', m, ...(t != null ? { t } : {}) });
    const nameOf = (i) => i.id;
    const v4Of = (i) => {
      const rt = i.rt || {}, L = st().dyn.lease[dev.id + '/' + i.id];
      return rt.src === 'dhcp' ? { ip: rt.ip, bits: rt.bits, gw: rt.gw, dns: rt.dns || [], srv: dhcpServerIp(rt) ?? rt.gw ?? 0, len: L && L.key ? leaseLen(st(), L.key) : Math.max(1, Math.round((rt.exp || 0) - (st().clock || 0))) } : null;
    };
    // 已經排進 journal、還沒發生的那幾行（dhcpcd 結束了就不會發生；v4：只有這幾張網卡 IPv4 的，重新要的時候）
    const dropLater = (pid, v4) => { const L = jrEvents(st(), dev.id), now = st().clock || 0; for (let k = L.length - 1; k >= 0; k--) if (L[k].k === 'msg' && L[k].id === 'dhcpcd' && L[k].pid === pid && L[k].t > now && (!v4 || v4.includes(L[k].v4))) L.splice(k, 1); };
    /** 手上的租約（送出去問、伺服器沒有回應的，過了那幾秒就沒有了） */
    const leaseOf = (rec, n) => { const l = rec.lease[n]; return l && !(l.till <= (st().clock || 0)) ? l : null; };
    /** 停掉某幾張網卡（stop_interface：removing interface；-k 再加上歸還租約、刪掉 dhcpcd 加的路由）。回傳還剩幾張 */
    const drop = (rec, names, release) => {
      let t = (st().clock || 0) + 0.001, llGone = false;
      const rel = [];
      syncLease(rec);
      for (const n of names) {
        J(rec.pid, `${n}: removing interface`, 6, t);
        const l = leaseOf(rec, n), ll = rec.ll[n], fk = (rec.fkey || {})[n];
        // dhcp_drop：歸還的話租約檔也刪掉（-x、Ctrl+C 留著，下次先試這一份）
        if (release && fk) delete file()[fk];
        if (fk) { rec.fops = (rec.fops || []).filter((x) => x.k !== fk); delete rec.fkey[n]; }
        if (rec.dropAt) delete rec.dropAt[n];
        if (release && l) {
          J(rec.pid, `${n}: releasing lease of ${fmtIp(l.ip)}`, 6, t);
          J(rec.pid, `${n}: deleting route to ${fmtIp(netOf(l.ip, l.bits))}/${l.bits}`, 6, t);
          if (l.gw != null && !rec.nogw) J(rec.pid, `${n}: deleting default route via ${fmtIp(l.gw)}`, 6, t);
          rel.push(n);
        }
        if (release && ll != null) { J(rec.pid, `${n}: deleting route to 169.254.0.0/16`, 6, t); if (!rec.nogw) J(rec.pid, `${n}: deleting default route`, 6, t); }
        const lx = ifOf(n); if (ll != null || (lx && lx.rt && lx.rt.src === 'apipa')) llGone = true;
        t += 0.001;
        rec.ifs = rec.ifs.filter((x) => x !== n);
        delete rec.lease[n]; delete rec.ll[n];
      }
      if (rel.length) { dhcpRelease(st(), dev.id, rel); ctx.commit(false); dev = st().devices[dev.id] || dev; }
      else if (llGone) { ctx.commit(false); dev = st().devices[dev.id] || dev; } // IPv4LL 的位址跟著 dhcpcd 拿掉
      return rec.ifs.length;
    };
    const exitRec = (k, rec, t) => { J(rec.pid, 'dhcpcd exited', 6, t ?? (st().clock || 0) + 0.004); delete R()[k]; };
    /** 這張網卡現在向 DHCP 伺服器要得到的（伺服器沒有回應、先沿用的舊租約不算） */
    const v4Got = (i) => { const v = v4Of(i); return v && !i.rt.held ? v : null; };
    /** 照 dhcpcdV4 的事件記下來：租約檔的寫入與刪除、網卡上的位址什麼時候拿掉、什麼時候開始用 IPv4LL */
    const note4 = (rec, e, t, v) => {
      const k = (rec.fkey ||= {})[e.n];
      if (e.bind) { const { ip, bits, gw, dns, srv, len } = v; (rec.fops ||= []).push({ t, k, v: { ip, bits, gw, dns, srv, len } }); }
      if (e.lost) (rec.fops ||= []).push({ t, k, v: null });
      if (e.drop) (rec.dropAt ||= {})[e.n] = t;
      if (e.ll) { rec.ll[e.n] = ipv4llAddr(dev, ifOf(e.n)); (rec.llAt ||= {})[e.n] = t; }
    };
    /** 重新要一次（-n：dhcp_reboot，跟重新執行一樣先試手上的租約；-N：續約，訊息都是 debug） */
    const again = (rec, names, how) => {
      const opt = rec.opt || { reboot: 5, noll: !rec.ll4, nogw: rec.nogw }, now = st().clock || 0;
      syncLease(rec);
      names = names.filter((n) => { const i = ifOf(n); return i && i.mode === 'dhcp' && i.rt.link && !opt.v6only; });
      const olds = new Map(names.map((n) => [n, leaseOf(rec, n)])), had = new Map(names.map((n) => { const { rt } = ifOf(n); return [n, rt.src === 'dhcp' ? rt.ip : null]; }));
      if (how === 'HUP') dropLater(rec.pid, names);
      dhcpRenew(st(), dev.id, names, how === 'HUP' ? names.filter((n) => !olds.get(n) || !opt.reboot) : []); ctx.commit(false); dev = st().devices[dev.id] || dev;
      for (const n of names) {
        const i = ifOf(n), old = olds.get(n), v = v4Got(i), t = now + 0.001;
        (rec.fkey ||= {})[n] ||= leaseName(i);
        if (how !== 'HUP') {
          if (!old || !v) continue;
          if (v.ip !== old.ip) J(rec.pid, `${n}: leased ${fmtIp(v.ip)} for ${v.len} seconds`, 6, t + 0.011);
          rec.lease[n] = { ...v, reason: 'RENEW' };
          note4(rec, { n, bind: true }, t + 0.011, v);
          continue;
        }
        rec.fops = (rec.fops || []).filter((x) => x.k !== rec.fkey[n]);
        if (rec.dropAt) delete rec.dropAt[n];
        const ev = [];
        dhcpcdV4((dt, m, p = 6, more = {}) => ev.push({ t: t + dt, m, p, n, ...more }), n,
          { ...(v || {}), ok: !!v, had: had.get(n), old, ll: v ? null : ipv4llAddr(dev, i), llOn: rec.ll[n] != null, running: true }, opt, `${dev.id}|${Math.round(now * 10)}`, 0);
        ev.sort((a, b) => a.t - b.t);
        for (const e of ev) { J(rec.pid, e.m, e.p, e.t, n); note4(rec, e, e.t, v); }
        const bound = ev.find((e) => e.bind), gone = ev.find((e) => e.drop);
        if (bound) { rec.lease[n] = { ...v, reason: bound.bind }; delete rec.ll[n]; if (rec.llAt) delete rec.llAt[n]; }
        else if (old && gone) rec.lease[n] = { ...old, till: gone.t };
        else delete rec.lease[n];
      }
      if (how === 'HUP') { ctx.commit(false); dev = st().devices[dev.id] || dev; }
    };

    // ── 1. 照 pidfile 送訊號：kill 失敗（一般帳號送給 root 的程式）是 kill: Operation not permitted ──
    if (o.sig && R()[key]) {
      const rec = R()[key];
      if (!o.quiet) say(`sending signal ${o.sig} to pid ${rec.pid}`);
      if (!sudo) { say('kill: Operation not permitted', 3); print('  ↳ 送訊號給 root 跑的 dhcpcd 要 root 權限：前面加 sudo', 'hint'); setCode(1); return; }
      const t = (st().clock || 0) + 0.001;
      if (o.sig === 'HUP') { J(rec.pid, 'received SIGHUP, rebinding', 6, t); again(rec, rec.ifs, 'HUP'); setCode(0); return; }
      if (o.sig === 'USR1') { J(rec.pid, 'received SIGUSR1, renewing', 6, t); again(rec, rec.ifs, 'USR1'); setCode(0); return; }
      dropLater(rec.pid);
      J(rec.pid, o.sig === 'ALRM' ? 'received SIGALRM, releasing' : 'received SIGTERM, stopping', 6, t);
      drop(rec, [...rec.ifs], o.sig === 'ALRM');
      exitRec(key, rec);
      // 每 100 毫秒看一次 pidfile 還在不在
      if (!o.quiet) say(`waiting for pid ${rec.pid} to exit`);
      if ((await sleepSim(0.1)).aborted) return 'aborted';
      setCode(0);
      return;
    }

    // ── 2. 控制 socket：先試這張網卡（含 -4 / -6）、再試不分 IPv4 / IPv6 的、最後試 manager 的；-U 用 0666 的 unpriv socket ──
    const socks = manager ? [''] : [key, r.ifs[0], ''];
    const ck = socks.find((k) => R()[k]);
    if (ck != null && (sudo || o.dump)) {
      const rec = R()[ck];
      J(rec.pid, `control command: ${['dhcpcd', ...words].join(' ')}`);
      if (o.dump) {
        const names = r.ifs.length ? r.ifs : rec.ifs;
        for (const n of names) { const l = leaseOf(rec, n); if (l && !o.v6only) dhcpcdDump({ ...l, iface: n }).forEach(out); }
        if (rec.v6dhcp && !o.v4only) print('  ↳ DHCPv6 的租約（protocol=dhcp6 那一段）沒有模擬', 'hint');
        setCode(0);
        return;
      }
      if (!o.quiet) say('sending commands to dhcpcd process');
      const names = (r.ifs.length ? r.ifs : [...rec.ifs]).filter((n) => rec.ifs.includes(n));
      // 只管一張網卡的 dhcpcd 停掉那張就結束了（stop_interface 的 eloop_exit）；manager 繼續管別張
      if (o.sig === 'ALRM' || o.sig === 'TERM') { if (ck) dropLater(rec.pid); drop(rec, names, o.sig === 'ALRM'); if (ck) exitRec(ck, rec); }
      else if (o.sig === 'HUP' || o.sig === 'USR1') again(rec, names, o.sig);
      setCode(0);
      return;
    }
    // 打不開：一般帳號連 0660 的 socket 是 EACCES（看最後一次試的那個），根本沒有是 ENOENT
    const eacces = !sudo && !o.dump && !!R()[socks[socks.length - 1]];
    if (eacces) say('main: control_open: Permission denied', 3);
    if (o.dump || o.sig === 'ALRM' || o.sig === 'TERM') {
      if (!eacces) say('dhcpcd is not running', 3);
      if (!eacces && !o.dump) print('  ↳ 沒有在跑的 dhcpcd 可以停：Ubuntu 的網卡平常是 NetworkManager 管的（要重新要位址：sudo nmcli connection up <連線的名稱>，名稱看 nmcli device）', 'hint');
      setCode(1);
      return;
    }
    if (eacces) { print('  ↳ dhcpcd 要用 root 執行：前面加 sudo', 'hint'); setCode(1); return; }

    // ── 3. 自己開始：一般帳號建不了 /run/dhcpcd，也寫不了 pidfile ──
    if (!sudo) {
      if (!B().run) say('main: mkdir: /run/dhcpcd: Permission denied', 3);
      say(`main: pidfile_lock: ${pidPath(key)}: ${B().run ? 'Permission denied' : 'No such file or directory'}`, 3);
      print('  ↳ dhcpcd 會改網卡的位址與路由，要用 root 執行：前面加 sudo', 'hint');
      setCode(1);
      return;
    }
    const all = dev.ifaces.filter((i) => i.rt && i.rt.mac);
    const named = r.ifs.map((n) => ({ n, i: ifOf(n) }));
    const ifs = manager && !r.ifs.length ? all : named.filter((x) => x.i).map((x) => x.i);
    const auto4 = (i) => i.mode === 'dhcp' || !i.rt || i.rt.ip == null;
    const fixed = ifs.filter((i) => !o.v6only && !auto4(i));
    if (fixed.length && !manager) {
      print(`  ↳ ${fixed.map(nameOf).join('、')} 是手動設定的位址（NetworkManager 的 ipv4.method manual）：模擬不讓 dhcpcd 在上面另外要一個位址。要改成自動取得：sudo nmcli connection modify ${nmConName(fixed[0]) || nameOf(fixed[0])} ipv4.method auto → sudo nmcli connection up ${nmConName(fixed[0]) || nameOf(fixed[0])}`, 'hint');
      setCode(1);
      return;
    }
    if (r.unsup.length) print(`  ↳ 模擬沒有做這些選項：${r.unsup.join(' ')}（照樣接受，沒有作用）`, 'hint');
    if (o.debug) print('  ↳ -d 的除錯訊息（sending DISCOVER、ARP probing…）沒有模擬，只印 INFO 以上的', 'hint');
    // 引擎：IPv4 重新要一次（和 NetworkManager 共用同一份租約）；場景裡播 DHCP / DHCPv6 的封包
    const go4 = ifs.filter((i) => !o.v6only && auto4(i));
    const had = new Map(go4.map((i) => [i.id, i.rt && i.rt.src === 'dhcp' ? i.rt.ip : null]));
    // 上次的租約檔還沒過期：先問那個位址還能不能用（INIT-REBOOT）；-y 0 是不試
    for (const rec of Object.values(R())) syncLease(rec);
    const olds = new Map(go4.map((i) => [i.id, o.reboot > 0 && i.rt && i.rt.link ? leaseLive(file(), leaseName(i), t0) : null]));
    if (go4.length) { dhcpRenew(st(), dev.id, go4.map((i) => i.id), go4.filter((i) => !olds.get(i.id)).map((i) => i.id)); ctx.commit(false); dev = st().devices[dev.id] || dev; }
    const live = ifs.map((i) => ifOf(i.id) || i);
    const tr4 = go4.length ? dhcpTrace(st(), dev.id, { only: go4.map((i) => i.id), asks: Object.fromEntries([...olds].filter(([, x]) => x).map(([n, x]) => [n, x.ip])), strict: true }) : null;
    const tr6 = !o.v4only && live.some((i) => i.rt.v6 && i.rt.v6.ra && (i.rt.v6.ra.M || i.rt.v6.ra.O)) ? dhcp6Trace(st(), dev.id) : null;
    if (tr4 || tr6) app.showTrace(`${dev.name}> ${line}`, [...(tr4 ? tr4.log : []), ...(tr6 ? tr6.log : [])], tr4 ? tr4.hops : [], { ok: (tr4 || tr6).ok, reason: (tr4 || tr6).reason, failDev: dev.id });
    if (!B().duid) {
      const first = live.find((i) => i.rt.link) || live[0];
      B().duid = duidLlt(Math.floor(SIM_EPOCH / 1000 + t0) - 946684800, first && first.rt.mac);
    }
    const facts = live.map((i) => {
      const v = go4.some((x) => x.id === i.id) ? v4Got(i) : null, old = olds.get(i.id) || null;
      return {
        id: nameOf(i), mac: i.rt.mac, link: !!(i.rt.link && i.rt.active), duid: B().duid,
        v4: go4.some((x) => x.id === i.id) ? (v ? { ok: true, ...v, had: had.get(i.id), old } : { ok: false, had: had.get(i.id), old, ll: i.rt.link && i.rt.active && i.mode === 'dhcp' ? ipv4llAddr(dev, i) : null }) : null,
        v6: o.v4only ? null : v6Facts(i, DHCP6_PREF, DHCP6_VALID),
      };
    });
    const plan = dhcpcdPlan({ ifaces: facts, o, seed: `${dev.id}|${Math.round(t0 * 10)}` });
    for (const x of named) if (!x.i) plan.ev.push({ t: 0.005, m: `${x.n}: interface not found`, p: 3, mgr: true });
    plan.ev.sort((a, b) => a.t - b.t);
    const pid = allocPid(st(), dev.id, 7), mpid = pid + 2; // launcher → 第一個子行程（setsid）→ manager，後面是 privsep 的幾個 proxy
    B().run = true;
    if (!ifs.length) {
      // 寫的網卡都不存在：manager 印完 interface not found 就結束
      for (const e of plan.ev.filter((x) => x.t <= 0.005)) { J(e.mgr ? mpid : pid, e.m, e.p, t0 + e.t); if (!(o.quiet && e.p >= 6)) say(e.m, e.p); }
      setCode(1);
      return;
    }
    const when = dhcpcdWhen(plan.ev, o, manager, facts.some((f) => f.link));
    let shown = 0;
    const byId = new Map(facts.map((f) => [f.id, f])), rec = { pid: mpid, ifs: facts.map((f) => f.id), since: t0, lease: {}, ll: {}, llAt: {}, fkey: Object.fromEntries(live.filter((i) => byId.get(i.id).v4).map((i) => [i.id, leaseName(i)])) };
    /** 前景的時候發生的：馬上做（租約檔、網卡上的位址拿掉） */
    const happen = (e) => {
      if (!e.bind && !e.lost) return;
      note4(rec, e, t0 + e.t, byId.get(e.n).v4);
      leaseSync(file(), { fops: rec.fops }, Infinity, () => false);
      rec.fops = [];
      if (e.drop) { delete rec.dropAt[e.n]; dhcpLost(st(), dev.id, [e.n]); ctx.commit(false); dev = st().devices[dev.id] || dev; }
    };
    const stopLines = ['received SIGINT, stopping', ...facts.map((f) => `${f.id}: removing interface`), 'dhcpcd exited'];
    const onAbort = o.quiet ? [] : stopLines.map((t) => ({ t, c: 'pre stderr' }));
    const abort = () => { const t = st().clock || 0; stopLines.forEach((m, k) => J(mpid, m, 6, t + 0.001 * (k + 1))); return 'aborted'; };
    for (const e of plan.ev) {
      if (e.t > when.at) break;
      if (e.t - shown >= 0.05) { if ((await sleepSim(e.t - shown, onAbort, 1)).aborted) return abort(); shown = e.t; }
      J(e.mgr ? mpid : pid, e.m, e.p, t0 + e.t);
      if (!(o.quiet && e.p >= 6) && !(o.bg && e.mgr)) say(e.m, e.p);
      happen(e);
    }
    if (when.at === Infinity) { await sleepSim(Infinity, onAbort, 1); return abort(); }
    if (when.at > shown) { if ((await sleepSim(when.at - shown, onAbort, 1)).aborted) return abort(); }
    const tEnd = t0 + when.at;
    const rest = plan.ev.filter((e) => e.t > when.at);
    const finish = (lines, code) => { lines.forEach(([m, p], k) => { J(mpid, m, p, tEnd + 0.001 * (k + 1)); if (!(o.quiet && p >= 6)) say(m, p); }); setCode(code); };
    if (when.why === 'timeout' && !manager) { finish([['timed out', 3], ['dhcpcd exited', 6]], 1); return; }
    if (when.why === 'ip' && o.oneshot) {
      const ll1 = o.noll ? [] : facts.filter((f) => f.v4 && f.v4.ll != null && plan.ev.some((e) => e.t <= when.at && e.m === `${f.id}: using IPv4LL address ${fmtIp(f.v4.ll)}`));
      if (ll1.length) { for (const f of ll1) (B().left ||= {})[f.id] = true; ctx.commit(false); dev = st().devices[dev.id] || dev; }
      finish([['exiting due to oneshot', 6], ['dhcpcd exited', 6]], 0);
      return;
    }
    if (when.why === 'timeout') finish([['timed out', 3]], 0);
    else if (when.why === 'carrier') finish([['no interfaces have a carrier', 4]], 0);
    else setCode(0);
    // 背景的 manager：之後的事寫進 journal（到了那一刻才看得到）
    for (const e of rest) { J(e.mgr ? mpid : pid, e.m, e.p, t0 + e.t, e.n); if (e.bind || e.lost) note4(rec, e, t0 + e.t, byId.get(e.n).v4); }
    const { lease, ll, llAt } = rec;
    for (const f of facts) {
      const why = plan.ev.find((e) => e.n === f.id && e.bind);
      if (f.v4 && f.v4.ok) lease[f.id] = { ip: f.v4.ip, bits: f.v4.bits, gw: f.v4.gw, dns: f.v4.dns, srv: f.v4.srv, len: f.v4.len, reason: why ? why.bind : 'BOUND' };
      else if (f.v4 && f.v4.ll != null && !o.noll) ll[f.id] = f.v4.ll;
    }
    for (const f of facts) {
      const e = !o.noll && f.v4 && f.v4.ll != null && plan.ev.find((x) => x.m === `${f.id}: using IPv4LL address ${fmtIp(f.v4.ll)}`);
      if (e) llAt[f.id] = t0 + e.t;
    }
    R()[key] = { ...rec, ll4: !o.noll && !o.v6only, nogw: !!o.nogw, opt: { reboot: o.reboot, noll: !!o.noll, noarp: !!o.noarp, nogw: !!o.nogw, v6only: !!o.v6only }, v6dhcp: facts.some((f) => f.v6 && f.v6.dhcp && f.v6.dhcp.stateful && f.v6.dhcp.ok) };
    for (const f of facts) if (B().left) delete B().left[f.id];
    if (Object.keys(ll).length || Object.keys(rec.dropAt || {}).length) { ctx.commit(false); dev = st().devices[dev.id] || dev; }
    // 第一次看到 rebinding：說明舊租約從哪裡來、結果怎麼了
    const told = !o.quiet && !o.bg && facts.find((f) => f.v4 && f.v4.old);
    if (told && !app.dhcpcdOldTold) {
      const { ok, ip, old } = told.v4, k = `/var/lib/dhcpcd/${rec.fkey[told.id]}.lease`;
      app.dhcpcdOldTold = true;
      print(`  ↳ rebinding：${k} 裡還有上次的租約，先問伺服器 ${fmtIp(old.ip)} 還能不能用（INIT-REBOOT）。${ok && ip === old.ip ? '伺服器同意，所以沒有 soliciting 和 offered。sudo dhcpcd -k 歸還的話，這個檔案才會刪掉' : ok ? '伺服器回 NAK 不同意，所以放棄舊租約、從 soliciting 重來' : `${o.reboot} 秒都沒有伺服器回應，所以放棄舊租約、從 soliciting 重來`}`, 'hint');
    }
    if (when.why === 'ip' && !o.quiet && !o.bg && !app.dhcpcdTold) { app.dhcpcdTold = true; print('  ↳ 拿到第一個能用的位址就回到提示字元了：dhcpcd 留在背景，之後的訊息在 journalctl -t dhcpcd 看得到（停掉：sudo dhcpcd -x）', 'hint'); }
  }

  /** 根憑證（Ubuntu / Debian）：.crt 檔放進 /usr/local/share/ca-certificates/，再 update-ca-certificates 才會加進系統信任的清單 */
  function caCmd(c, args, sudo) {
    const trust = (dev.trust ||= []), has = trust.includes(CORP_CA), drop = !!(app.caDrop ||= {})[dev.id];
    const pem = (n) => n.replace(/[^\w]+/g, '_') + '.pem';
    if (c === 'ls') {
      if (/\/etc\/ssl\/certs/.test(args.join(' '))) print([...PUBLIC_CAS, ...trust].map(pem).concat('ca-certificates.crt').join('  '), 'pre');
      else if (has || drop) print('corp-root-ca.crt', 'pre');
      return;
    }
    if (c === 'cp') {
      const [src, dst] = args.filter((a) => !a.startsWith('-'));
      if (!/(^|\/)corp-root-ca\.crt$/.test(src || '')) { print(`cp: cannot stat '${src || ''}': No such file or directory`, 'bad'); print('  ↳ IT 放在家目錄的是 corp-root-ca.crt（ls 看得到）', 'hint'); return; }
      if (!/^\/usr\/local\/share\/ca-certificates(\/|$)/.test(dst || '')) { print(`cp: 這個模擬只認得放進 /usr/local/share/ca-certificates/`, 'warn'); return; }
      if (!sudo) { print("cp: cannot create regular file '/usr/local/share/ca-certificates/corp-root-ca.crt': Permission denied", 'bad'); print('  ↳ 那是系統的目錄，要 root 權限：前面加 sudo', 'hint'); return; }
      app.caDrop[dev.id] = true;
      if (!has) print('  ↳ 檔案放好了，還要 sudo update-ca-certificates 才會加進系統信任的清單', 'hint');
      return;
    }
    if (!sudo) { print("ln: failed to create symbolic link '/etc/ssl/certs/ca-certificates.crt.new': Permission denied", 'bad'); print('  ↳ 更新系統信任的憑證要 root 權限：前面加 sudo', 'hint'); return; }
    const add = drop && !has;
    print('Updating certificates in /etc/ssl/certs...', 'pre');
    print(`${add ? 1 : 0} added, 0 removed; done.`, add ? 'ok' : 'pre');
    print('Running hooks in /etc/ca-certificates/update.d...', 'pre');
    print('done.', 'pre');
    if (add) { dev.trust = [...trust, CORP_CA]; ctx.commit(true); }
    else if (!has) print('  ↳ 沒有新的憑證：先 sudo cp corp-root-ca.crt /usr/local/share/ca-certificates/（副檔名要是 .crt 才會被收進去）', 'hint');
  }

  /** cat /etc/resolv.conf、/etc/os-release、/etc/hostname */
  function sysFile(path) { for (const l of sysLines(path)) print(l.t, l.c); }
  /**
   * sudo 一開始會用 getaddrinfo 查自己的主機名稱：sudo hostname 改了名稱、/etc/hosts 又沒有這個名稱，DNS 也查不到的話，
   * 每一次 sudo 都先印這一行（指令還是照樣執行）—— Ubuntu 上改了主機名稱忘了改 /etc/hosts 最常看到的訊息
   */
  /**
   * /etc/machine-info（hostnamectl 寫的）：env-file.c 的 write_env_var —— 有空白或 shell 的特殊字元就加雙引號（裡面的 " \\ ` $ 前面加反斜線）
   */
  function machineInfoLines() {
    const info = (sysH() || {}).info || {};
    // eslint-disable-next-line no-control-regex
    return Object.entries(info).map(([k, v]) => (/[\s"\\`$*?[\]'()<>|&;!]|[\x00-\x1f\x7f]/.test(v) ? `${k}="${v.replace(/["\\`$]/g, '\\$&')}"` : `${k}=${v}`));
  }
  /**
   * lsb_release 與 hostnamectl（ui/term-sysinfo.js）：hostnamectl 改的 /etc/hostname、/etc/machine-info 記在設備上，核心的主機名稱記到這一次開機為止
   */
  function sysinfoCmd(c, sudo, line, env) {
    const words = shellWords(line, shVars()).slice(sudo ? 2 : 1), tty = !piped();
    allocPid(st(), dev.id, 1);
    if (c === 'lsb_release') {
      const r = lsbRelease(words, { tty });
      for (const l of r.err) print(l, r.code ? 'bad stderr' : 'pre stderr');
      for (const l of r.out) print(l, 'pre stdout');
      setCode(r.code);
      return;
    }
    const d = st().devices[dev.id] || dev, sh = d.sysHost || {};
    const hc = { root: sudo, tty, cols: cols(), env, now: deviceTime(st(), d).ms, kern: KHOST(), stat: ETCHOST(), info: sh.info || {}, dmi: dmiOf(d), machineId: machineIdOf(d), bootId: bootIdOf(st(), d), kernel: KERNEL };
    const r = hostnamectlCmd(words, hc);
    if (r.bus) { const pid = busUnit('systemd-hostnamed.service', 'Hostname Service', '/usr/lib/systemd/systemd-hostnamed'); for (const m of r.logs || []) jrAdd(st(), dev.id, { k: 'msg', id: 'systemd-hostnamed', comm: 'systemd-hostnam', exe: '/usr/lib/systemd/systemd-hostnamed', pid, unit: 'systemd-hostnamed.service', m }); }
    for (const l of r.out) print(l, 'pre stdout');
    for (const l of r.err) print(l, /^Hint: /.test(l) ? 'pre stderr' : 'bad stderr');
    setCode(r.code);
    if (r.cut && !app.hostctlCutTold && (app.hostctlCutTold = true))
      print(`  ↳ 畫面只有 ${r.cut} 個字寬：systemd 的表格照終端機的寬度把放不下的值從後面截掉（…），真的終端機也一樣。看完整的：hostnamectl | cat`, 'hint');
    if (r.remote) print('  ↳ 這個模擬的 hostnamectl 沒有 -H（用 SSH 問別台）與 -M（容器）：到那一台的終端機直接執行 hostnamectl', 'hint');
    if (r.err.some((l) => l.endsWith('Interactive authentication required.')) && !app.polkitTold && (app.polkitTold = true))
      print('  ↳ 改主機名稱要 root 權限（polkit 的 org.freedesktop.hostname1）：前面加 sudo', 'hint');
    if (r.set) {
      const now = st().clock || 0, b = bootT(), next = { ...sh };
      if (r.set.stat !== ETCHOST()) {
        // 這一次開機第一次改：記下開機時的名稱（提示字元還是用它）
        if (!(sh.at != null && (b == null || sh.at > b))) next.bootName = ETCHOST() || 'localhost';
        next.stat = r.set.stat; next.at = now;
      }
      if (Object.keys(r.set.info).length) next.info = r.set.info; else delete next.info;
      d.sysHost = next;
      if (r.set.kern !== KHOST()) setKHost(r.set.kern);
      ctx.commit(false);
      if (r.set.stat !== (sh.stat !== undefined ? sh.stat : HOST) && !app.hostctlTold && (app.hostctlTold = true))
        print(`  ↳ /etc/hostname 與核心的主機名稱都改成 ${r.set.stat || 'localhost'} 了（hostname、uname -n 馬上看得到）；提示字元的 ${PHOST()} 是 bash 登入時讀的，重新開機之後才會變。/etc/hosts 沒有跟著改：127.0.1.1 還是 ${HOST}，之後 sudo 會說 unable to resolve host`, 'hint');
    }
  }
  /**
   * D-Bus 叫起來的服務（systemd-hostnamed、systemd-timedated）：還在跑（上一次用過不到 30 秒）就沿用，不然 systemd 再叫一次（journal 有 Starting / Started，
   * 閒置 30 秒之後 Deactivated successfully）。回傳它的 pid
   */
  function busUnit(unit, desc, exe) {
    const now = st().clock || 0, b = bootT();
    const last = [...jrEvents(st(), dev.id)].reverse().find((e) => e.k === 'dbus' && e.unit === unit);
    if (last && last.boot === (b ?? last.boot) && now <= last.until) { last.until = now + 30; return last.pid; }
    const pid = allocPid(st(), dev.id, 1);
    jrAdd(st(), dev.id, { k: 'dbus', unit, desc, exe, pid, until: now + 30 });
    return pid;
  }
  /** sudo 寫進 journal 的那一行：user : TTY=tty1 ; PWD=… ; USER=root ; COMMAND=完整路徑 參數（找不到的指令是 command not found） */
  function sudoLog(line) {
    const w = shellWords(line, shVars()), args = w.slice(1);
    if (!args.length || args[0].startsWith('-')) return;
    const SECURE = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/snap/bin';
    const path = args[0].includes('/') ? args[0] : pathSearch(args[0], SECURE, typeCtx())[0];
    const pid = allocPid(st(), dev.id, 1);
    jrAdd(st(), dev.id, { k: 'sudo', pid, user: USER, tty: 'tty1', pwd: pwd(), cmd: [path || args[0], ...args.slice(1)].join(' '), args: args.join(' '), ...(path ? {} : { bad: 'command not found' }) });
    if (path) sudoOpen.push({ pid, args: args.join(' ') });
  }
  /** 給 engine/journal.js 的這台電腦：每一筆的主機名稱、網路卡、時區（ui/term-journal.js 的 journalCtx） */
  function journalOf2(zone) {
    const d = st().devices[dev.id] || dev, ifs = d.ifaces || [];
    const ifOf = (id) => ifs.find((i) => i.id === id) || {};
    // 核心的主機名稱：那一次開機開機時是 /etc/hostname（還沒改過就是安裝時的名稱），這一次開機之後 hostname / hostnamectl 改過的照改的時間
    const hostAt = (t, key) => {
      const s = d.sysHost, k = (app.kernHost || {})[kernKey()];
      if (key === bootT() && k && k.boot === key && k.at != null && t >= k.at) return k.name;
      const b = key === 'firstboot' ? -Infinity : key;
      if (s && s.at != null && s.at <= b) return s.stat || 'localhost';
      return (s && s.at != null ? s.bootName : null) ?? HOST;
    };
    return {
      nowMs: deviceTime(st(), d).ms, zone, user: USER, host: hostAt,
      mac: (id) => String((ifOf(id).rt || {}).mac || ifOf(id).mac || '').toLowerCase(),
      ip: (id) => { const rt = ifOf(id).rt || {}; return rt.ip != null ? `${fmtIp(rt.ip)}/${rt.bits ?? 24}` : null; },
      dhcp: (id) => ifOf(id).mode === 'dhcp', gw: (id) => (ifOf(id).rt || {}).gw != null, carrier: (id) => (ifOf(id).rt || {}).link !== false,
      ntp: !(d.clock && d.clock.sync === false),
    };
  }
  /**
   * journalctl：輸出到終端機的交給 less（LESS=FRSXMK：放得下一頁就直接印完）；-f 照模擬時鐘每秒看一次有沒有新的紀錄，Ctrl+C 結束（journalctl 收到 SIGINT
   * 之後自己再送一次給自己：130）
   */
  async function dmesgCmd(sudo, line, env) {
    const words = shellWords(line, shVars()).slice(sudo ? 2 : 1), tty = !piped();
    const d = st().devices[dev.id] || dev, zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(d);
    const mk = () => {
      const jc = journalCtx(st(), d, journalOf2(zone)), now = deviceTime(st(), d).ms, b = bootsOf(st(), d);
      return { recs: kmsgOf(st(), d, jc), root: sudo, tty, env, zone, nowMs: now, bootMs: now - ((st().clock || 0) - b[b.length - 1].b) * 1000 };
    };
    const r = dmesgRun(words, mk());
    for (const l of r.err) print(l, 'bad stderr');
    setCode(r.code);
    if (r.restricted && !app.dmesgTold) { app.dmesgTold = true; print('  ↳ Ubuntu 的 kernel.dmesg_restrict 是 1：一般帳號不能讀核心的訊息緩衝區（/dev/kmsg）。前面加 sudo；或用 journalctl -k（同樣的訊息，第一個帳號在 adm 群組，讀得到系統的 journal）', 'hint'); }
    if (r.hint) print('  ↳ ' + r.hint, 'hint');
    if (r.clear) kmsgClear(st(), d);
    if (r.pager && tty) {
      // util-linux 的 pager：沒有設 LESS 的話是 LESS=FRSX（不是 systemd 的 FRSXMK：提示列只有冒號、Ctrl+C 不會離開）
      const q = await pageOut(r.out, { less: env.LESS != null ? String(env.LESS) : 'FRSX' });
      if (!app.dmesgPagerTold && q === 'paged') { app.dmesgPagerTold = true; print('  ↳ -H 會交給 less（LESS=FRSX）：空白鍵下一頁、b 上一頁、g / G 頭尾、/字 搜尋、q 離開（沒有 K：Ctrl+C 不會離開）。加 -P（--nopager）就不分頁', 'hint'); }
      return null;
    }
    for (const l of r.out) print(l, 'pre stdout');
    if (!r.follow) return null;
    if (app.paused && !piped()) print('  ↳ 模擬時間暫停中：按上方的繼續，新的訊息才會出現', 'hint');
    let fl = r.follow;
    for (;;) {
      if ((await sleepSim(1)).aborted) return 'aborted';
      const nx = dmesgFollow(mk(), fl);
      for (const l of nx.out) print(l, 'pre stdout');
      fl = nx.follow;
    }
  }
  async function journalCmd(sudo, line, env) {
    const words = shellWords(line, shVars()).slice(sudo ? 2 : 1), tty = !piped();
    const pid = allocPid(st(), dev.id, 1), d = st().devices[dev.id] || dev;
    const zone = env.TZ != null ? tzEnv(env.TZ) : hostZone(d);
    const mk = () => ({ ...journalCtx(st(), st().devices[dev.id] || d, journalOf2(zone)), tty, cols: cols(), env, root: sudo, uid: sudo ? 0 : 1000, hashKey: pid });
    const r = journalctlCmd(words, mk());
    for (const l of r.err) print(l, r.code || /^Failed|^Bad|^Unknown|^journalctl: |^Please|^--|^Extraneous|^Using/.test(l) ? 'bad stderr' : 'pre stderr');
    setCode(r.code);
    if (r.remote) print('  ↳ 這個模擬只有這台主機自己的 journal：-M（容器）、-D / --file（別的目錄或檔案）、--root、--image 都沒有東西可以讀', 'hint');
    if (r.needRoot === true) print('  ↳ 清掉舊的 journal 檔案要 root：前面加 sudo', 'hint');
    if (r.unsupported) { print(`  ↳ 這個模擬的 journalctl 沒有做 --${r.unsupported}`, 'hint'); setCode(1); return null; }
    if (r.needRoot === 'varlink') print('  ↳ 這是請 journald 做的事（連 /run/systemd/journal/io.systemd.journal，只有 root 能連）：前面加 sudo', 'hint');
    if (r.rotate || r.deleted) {
      const jf = ((st().dyn.jf ||= {})[dev.id] ||= {});
      if (r.rotate) (jf.rot ||= []).push(st().clock || 0);
      if (r.deleted && r.deleted.length) jf.del = [...(jf.del || []), ...r.deleted];
    }
    if (r.pager && tty) {
      const q = await pageOut(r.out, { end: r.end });
      if (q === 'intr') { setExit(app, dev.id, 130, true); return 'aborted'; }
      if (!app.pagerTold && q === 'paged') { app.pagerTold = true; print('  ↳ 輸出超過一頁：systemd 交給 less（LESS=FRSXMK）—— 空白鍵下一頁、b 上一頁、g / G 頭尾、/字 搜尋、q 離開。接到管線（| cat、| grep）或加 --no-pager 就不分頁', 'hint'); }
      return null;
    }
    for (const l of r.out) print(l, 'pre stdout');
    if (!r.follow) return null;
    if (app.paused && !piped()) print('  ↳ 模擬時間暫停中：按上方的繼續，新的紀錄才會出現', 'hint');
    let fl = r.follow;
    for (;;) {
      if ((await sleepSim(1)).aborted) return 'aborted';
      const nx = journalFollow(mk(), fl);
      for (const l of nx.out) print(l, 'pre stdout');
      fl = nx.follow;
    }
  }
  /** less：一頁放得下（F）就照一般的印（回傳 'fit'）；不然等按 q（'paged'）或 Ctrl+C（'intr'） */
  function pageOut(lines, o = {}) {
    const p = pagerStart(lines, { rows: rows(), cols: cols(), end: !!o.end, ...(o.less ? { less: o.less } : {}) });
    if (!p) { for (const l of lines) print(l, 'pre stdout'); return Promise.resolve('fit'); }
    pagerPaint(p, logs, true);
    return new Promise((done) => { (app.pager ||= {})[dev.id] = { p, done }; draw(); });
  }
  function sudoHostWarn() {
    const h = KHOST(), lo = h.toLowerCase();
    if (lo === 'localhost' || hostsLines(HOST).some((l) => !l.startsWith('#') && l.split(/\s+/).slice(1).some((n) => n.toLowerCase() === lo))) return;
    const r = resolveName(st(), dev.id, h, 0, {});
    if (r.ok) return;
    print(`sudo: unable to resolve host ${h}: ${eaiAgain(r) ? 'Temporary failure in name resolution' : 'Name or service not known'}`, 'bad stderr');
    if (!app.sudoHostTold) { app.sudoHostTold = true; print(`  ↳ /etc/hosts 只有 127.0.1.1 ${HOST}：改了主機名稱要一起改 /etc/hosts（或改回來：${ETCHOST() === HOST ? 'sudo hostname' : 'sudo hostnamectl hostname'} ${HOST}）`, 'hint'); }
  }
  /** cat / head / tail 的檔案都是 /etc 底下的這幾個系統檔（head -n 5 的 5 不算檔名） */
  function sysOnly(args) {
    const ps = args.filter((a, k) => !(a.startsWith('-') && a.length > 1) && !/^-n$|^-c$/.test(args[k - 1] || ''));
    return ps.length > 0 && ps.every((p) => SYS_FILE.test(p) || ROOT_FILE.test(p) || /^\/etc\/g?shadow$/.test(p));
  }
  /**
   * /proc 裡跟 free、uptime、w 同一份數字的檔案（procps 就是讀這幾個）：
   * /proc/uptime（開機幾秒、每顆 CPU 閒著的秒數加起來）、/proc/loadavg（負載、可以跑的 / 全部的執行緒、最近發出去的 pid —— 就是讀它的這個程式）、
   * /proc/meminfo、/proc/swaps（安裝程式建的 /swap.img，核心給第一個 swap 的優先順序是 -2）、/proc/sys/kernel/pid_max
   */
  function procLines(path) {
    if (path === '/proc/sys/kernel/pid_max') return ['4194304'];
    allocPid(st(), dev.id, 1); // 讀檔的這個程式（cat、grep…）
    const tab = procTable(st(), dev, { user: USER });
    if (path === '/proc/uptime') {
      const busy = tab.list.reduce((a, p) => a + (p.cpu || 0), 0) * 1.04;
      return [`${tab.up.toFixed(2)} ${Math.max(0, tab.up * tab.cpus - busy).toFixed(2)}`];
    }
    if (path === '/proc/loadavg') { const l = loadAvg(st(), dev, tab); return [`${l.avg.map(loadText).join(' ')} ${l.running}/${l.total + 1} ${l.last}`]; }
    const m = memInfo(st(), dev, tab);
    if (path === '/proc/meminfo') return meminfoLines(m);
    // mm/swapfile.c 的 swap_show
    const kb = m.SwapTotal, used = m.SwapTotal - m.SwapFree, name = '/swap.img';
    return ['Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority', ...(kb ? [`${name}${' '.repeat(Math.max(1, 40 - name.length))}file\t\t${kb}\t${kb < 1e7 ? '\t' : ''}${used}\t${used < 1e7 ? '\t' : ''}-2`] : [])];
  }
  /** 這幾個系統檔案的內容（管線裡的 grep 也讀得到） */
  function sysLines(path) {
    const pre = (t) => ({ t, c: 'pre' });
    if (path === '/etc/hostname') return [pre(ETCHOST())];
    if (path === '/proc/sys/kernel/hostname') return [pre(KHOST())];
    if (path === '/etc/lsb-release') return LSB_RELEASE.map(pre);
    if (path === '/etc/nftables.conf') return NFTABLES_CONF.map(pre);
    if (isUfwPath(path)) { const f = ufwFile(dev, path); return f ? f.lines.map(pre) : []; }
    // systemd-machine-id-setup 在安裝時寫的；boot_id 每次開機核心重新產生（有連字號的 UUID）
    if (path === '/etc/machine-id') return [pre(machineIdOf(dev))];
    if (path === '/proc/sys/kernel/random/boot_id') return [pre(uuidDashed(bootIdOf(st(), dev)))];
    if (path === '/etc/machine-info') return machineInfoLines().map(pre);
    if (path.startsWith('/sys/class/dmi/id/')) {
      const d = dmiOf(dev), k = path.slice(18);
      const v = { sys_vendor: d.sysVendor, product_name: d.productName, product_version: d.productVersion, product_family: d.model, bios_vendor: d.biosVendor, bios_version: d.biosVersion, bios_date: d.biosDate,
        chassis_type: String(d.chassisType), chassis_vendor: d.sysVendor, board_vendor: d.virt ? 'Intel Corporation' : d.sysVendor, board_name: d.boardName, product_serial: d.serial, product_uuid: d.uuid, board_serial: d.serial, chassis_serial: d.serial }[k];
      return [pre(v ?? '')];
    }
    if (path.startsWith('/proc/')) return procLines(path).map(pre);
    // base-files 13ubuntu10 的 /usr/lib/os-release（/etc/os-release 連到它）
    if (path === '/etc/os-release') return ['PRETTY_NAME="Ubuntu 24.04.1 LTS"', 'NAME="Ubuntu"', 'VERSION_ID="24.04"', 'VERSION="24.04.1 LTS (Noble Numbat)"', 'VERSION_CODENAME=noble', 'ID=ubuntu', 'ID_LIKE=debian',
      'HOME_URL="https://www.ubuntu.com/"', 'SUPPORT_URL="https://help.ubuntu.com/"', 'BUG_REPORT_URL="https://bugs.launchpad.net/ubuntu/"',
      'PRIVACY_POLICY_URL="https://www.ubuntu.com/legal/terms-and-policies/privacy-policy"', 'UBUNTU_CODENAME=noble', 'LOGO=ubuntu-logo'].map(pre);
    // 安裝程式寫的 /etc/hosts；/etc/passwd、/etc/group（ui/term-id.js）
    if (path === '/etc/hosts') return hostsLines(HOST).map((t) => (t.startsWith('#') ? { t, c: 'dim' } : pre(t)));
    if (path === '/etc/passwd' || path === '/etc/group') return (path === '/etc/passwd' ? passwdLines : groupLines)({ user: USER, docker: !!dev.docker, dev }).map(pre);
    // systemd-resolved 的 write_uplink_resolv_conf_contents()：每個上游的 DNS 伺服器一行 nameserver（第 4 個起 resolver 用不到，前面加一行說明）
    const dns = [...new Set(dev.ifaces.flatMap(dnsOf))];
    const head = ['# This is /run/systemd/resolve/resolv.conf managed by man:systemd-resolved(8).', '# Do not edit.', '#',
      "# This file might be symlinked as /etc/resolv.conf. If you're looking at", '# /etc/resolv.conf and seeing this text, you have followed the symlink.', '#',
      '# This is a dynamic resolv.conf file for connecting local clients directly to', '# all known uplink DNS servers. This file lists all configured search domains.', '#',
      '# Third party programs should typically not access this file directly, but only', '# through the symlink at /etc/resolv.conf. To manage man:resolv.conf(5) in a',
      '# different way, replace this symlink by a static file or a different symlink.', '#',
      '# See man:systemd-resolved.service(8) for details about the supported modes of', '# operation for /etc/resolv.conf.', ''];
    return [
      ...head.map((t) => ({ t, c: 'dim' })),
      ...(dns.length ? dns.flatMap((d, k) => [...(k === 3 ? [{ t: '# Too many DNS servers configured, the following entries may be ignored.', c: 'dim' }] : []), pre(`nameserver ${d}`)]) : [{ t: '# No DNS servers known.', c: 'dim' }]),
      pre('search .'),
      ...(dns.length ? [] : [{ t: '  ↳ 沒有 nameserver：這台沒有設定 DNS 伺服器', c: 'hint' }]),
    ];
  }

  /**
   * net-snmp 的 snmpget / snmpwalk / snmpset：
   *   snmpwalk -v2c -c <community> <IP> [OID]            整個子樹（沒給 OID 就是 mib-2）
   *   snmpget  -v2c -c <community> <IP> <OID>...          幾個物件
   *   snmpset  -v2c -c <community> <IP> <OID> <型別> <值>  型別：s 字串、i 整數
   *   SNMPv3：-v3 -l authPriv -u <使用者> -a SHA -A <認證密碼> -x AES -X <加密密碼>
   */
  function snmpCmd(c, args, line) {
    const op = c.slice(4), o = {}, pos = [];
    for (let k = 0; k < args.length; k++) {
      const m = args[k].match(/^-([vculaAxX])(.*)$/);
      if (m) { o[m[1]] = m[2] !== '' ? m[2] : args[++k]; continue; }
      if (/^-(O\w*|m|M|r|t)$/.test(args[k])) { if (!args[k].startsWith('-O')) k++; continue; } // 輸出格式、重試次數這些選項：收下來，不影響結果
      pos.push(args[k]);
    }
    const use = op === 'walk' ? 'snmpwalk -v2c -c <community> <IP> [OID]' : op === 'get' ? 'snmpget -v2c -c <community> <IP> <OID>...' : 'snmpset -v2c -c <community> <IP> <OID> <型別 s|i> <值>';
    const usage = (msg) => { if (msg) print(msg, 'bad'); print(`用法：${use}　（SNMPv3：-v3 -l authPriv -u <使用者> -a SHA -A <認證密碼> -x AES -X <加密密碼>）`, 'warn'); };
    const ver = String(o.v || '').toLowerCase();
    if (!ver) return usage('No log handling enabled - using stderr logging');
    if (!['1', '2c', '3'].includes(ver)) return usage(`Invalid version specified after -v flag: ${o.v}`);
    const host = pos.shift();
    if (!host) return usage('No hostname specified.');
    if (ver !== '3' && o.c == null) return usage('No community name specified.');
    if (ver === '3' && !o.u) return usage('No securityName specified');
    const r = resolve(host);
    if (!r.ok) { print(`snmp${op}: Unknown host (${host})`, 'bad'); print('  ↳ ' + r.reason, 'hint'); return; }
    const req = { op, ip: r.ip, ver: ver === '3' ? 'v3' : 'v2c', community: o.c, user: o.u, auth: o.A || '', priv: o.X || '', oids: [], sets: [] };
    const bad = (t) => { print(`${t}: Unknown Object Identifier (Sub-id not found: (top) -> ${String(t).replace(/^[\w-]+::/, '').split('.')[0]})`, 'bad'); print('  ↳ 這裡認得 system 與 interfaces 兩組：sysName.0、sysUpTime.0、ifDescr、ifOperStatus、ifAdminStatus.<編號>、ifHCInOctets…，或直接打數字的 OID', 'hint'); };
    if (op === 'set') {
      if (!pos.length || pos.length % 3) return usage();
      for (let k = 0; k < pos.length; k += 3) {
        const oid = oidOf(pos[k]);
        if (!oid) return bad(pos[k]);
        if (!/^[isux]$/.test(pos[k + 1])) { print(`${pos[k]}: Bad variable type (Type of attribute is ${pos[k + 1]}, s 是字串、i 是整數)`, 'bad'); return; }
        req.sets.push([oid, pos[k + 1], pos[k + 2]]);
      }
    } else {
      if (op === 'get' && !pos.length) return usage('Missing object name');
      for (const t of pos) { const oid = oidOf(t); if (!oid) return bad(t); req.oids.push(oid); }
    }
    const a = snmpAsk(st(), dev.id, req);
    app.showTrace(`${dev.name}> ${line}`, [...r.log, ...a.res.log], [...r.hops, ...a.res.hops], a.res);
    for (const l of a.lines) print(l, a.ok ? 'pre' : 'bad');
    if (a.why) print('  ↳ ' + a.why, 'hint');
    if (!a.ok && /^Timeout/.test(a.lines[0]) && ver !== '3') print('  ↳ SNMP v1 / v2c 的 community 不對、來源不在允許的清單裡，設備都是直接丟掉、什麼都不回：從這一端看起來和「不通」一模一樣', 'hint');
    if (a.changed) { print(`  ↳ ${st().devices[a.dev].name} 的設定被改掉了：SNMP 的 SET 不用登入，知道 RW 的 community 就能改`, 'hint'); ctx.commit(false); }
  }

  /**
   * traceroute（Linux 的那一套）：一站一站送探測封包，每一站三個。預設是 UDP（目的埠 33434 起，每送一個加 1），-I 改用 ICMP Echo、-T 用 TCP SYN（要 root）。
   * -p 埠、-m 最多幾站、-f 從第幾站開始、-q 每一站送幾個、-n 不把位址反解成名稱、-4 / -6；最後面的數字是探測封包的大小
   */
  function traceCmd(c, args, line, sudo) {
    const takes = ['-p', '-m', '-f', '-q', '-w', '-N', '-z', '-s', '-i', '-t'];
    let target = '', method = 'udp', port = null, max = 30, first = 1, nq = 3, bad = null, size = null;
    const int = (v, lo, hi) => /^\d+$/.test(String(v ?? '')) && +v >= lo && +v <= hi;
    for (let k = 0; k < args.length; k++) {
      const x = args[k];
      if (takes.includes(x)) {
        const v = args[++k];
        if (x === '-p') { if (int(v, 1, 65535)) port = +v; else bad = `Cannot handle \`-p' option with arg \`${v ?? ''}' (argc ${k})`; }
        if (x === '-m') { if (int(v, 1, 255)) max = +v; else bad = 'max hops cannot be more than 255'; }
        if (x === '-f') { if (int(v, 1, 255)) first = +v; else bad = 'first hop out of range'; }
        if (x === '-q') { if (int(v, 1, 10)) nq = +v; else bad = 'no more than 10 probes per hop'; }
        continue;
      }
      if (x === '-I' || x === '--icmp') method = 'icmp';
      else if (x === '-T' || x === '--tcp') method = 'tcp';
      else if (x === '-U' || x === '--udp') method = 'udp';
      else if (!x.startsWith('-')) { if (!target) target = x; else if (int(x, 28, 65000)) size = +x; }
      else if (!['-n', '-4', '-6', '-F', '-r', '-e', '-A', '-d'].includes(x)) bad ||= `Bad option \`${x}' (argc ${k + 1})`;
    }
    const numeric = args.includes('-n');
    const fam = args.includes('-4') ? 4 : args.includes('-6') || c.endsWith('6') ? 6 : 0;
    if (!target) { print('用法：traceroute [-I | -T] [-p 埠] [-m 最多幾站] [-f 從第幾站] [-q 每站幾個] [-n] [-4 | -6] <IP 或網域>', 'warn'); return; }
    if (bad) { print(bad, 'bad'); return; }
    if (first > max) { print('first hop out of range', 'bad'); return; }
    // TCP SYN 的探測封包要自己組（raw socket），一般使用者不行
    if (method === 'tcp' && !sudo) {
      print('You do not have enough privileges to use this traceroute method.', 'bad');
      print('socket: Operation not permitted', 'bad');
      print('  ↳ -T（TCP SYN）要 root 權限：前面加 sudo。預設的 UDP 與 -I（ICMP Echo）不用', 'hint');
      return;
    }
    const named = !target.includes(':') && parseIp(target) == null;
    // 用名稱：電腦有全域的 IPv6 位址、名稱又有 AAAA 時優先用 IPv6（-4 / -6 可以指定）
    const r6 = named && fam !== 4 && st().v6 && (fam === 6 || dev.ifaces.some((i) => i.rt.v6 && i.rt.v6.addrs.length)) ? resolveName(st(), dev.id, target, 0, { type: 'AAAA' }) : null;
    if (named && fam === 6 && !(r6 && r6.ok)) { print(`${target}: ${r6 ? gaiText(r6) : 'Name or service not known'}`, 'bad'); print('  ↳ ' + (r6 ? r6.reason : '這台電腦沒有 IPv6'), 'hint'); return; }
    const v6 = target.includes(':') || !!(r6 && r6.ok);
    let dst, pre = { log: [], hops: [] };
    if (v6) {
      dst = r6 && r6.ok ? r6.ip6 : parseIp6(target);
      if (dst == null) { print(`traceroute: ${target}: Name or service not known`, 'bad'); print('  ↳ IPv6 位址的格式不正確', 'hint'); return; }
      if (r6) pre = r6;
    } else {
      const r = resolve(target);
      if (!r.ok) { print(`${target}: ${eaiAgain(r) ? 'Temporary failure in name resolution' : 'Name or service not known'}`, 'bad'); print('  ↳ ' + r.reason, 'hint'); return; }
      dst = r.ip; pre = r;
    }
    const a = v6 ? fmtIp6(dst) : fmtIp(dst), bytes = size ?? (v6 ? 80 : 60);
    const t = traceroute(st(), dev.id, { dst, v6, method, ...(port ? { port } : {}), max, first, probes: nq, bytes });
    const res = t.res, name = (id) => (st().devices[id] ? st().devices[id].name : '');
    app.showTrace(`${dev.name}> ${line}`, [...pre.log, ...t.log], [...pre.hops, ...t.hops], { ...res, ok: t.reached });
    if (v6 && r6 && r6.ok && fam !== 6) print(`  ↳ ${target} 有 AAAA 記錄，這台電腦也有 IPv6 位址，所以用 IPv6；要用 IPv4 請加 -4`, 'hint');
    print(`traceroute to ${named ? target : a} (${a}), ${max} hops max, ${bytes} byte packets`);
    const out = v6 ? null : lookupRoute(dev, dst), mine = out && out.iface && out.iface.rt ? out.iface.rt.ip : null;
    const local = !t.reached && res.failDev === dev.id && res.phase === 'request' && !res.ttlx;
    // 這台電腦自己就沒有往那裡的路由：探測封包根本送不出去
    if (local && (v6 ? res.failCode === 'N' : mine == null)) {
      print('connect: Network is unreachable', 'bad');
      print('  ↳ ' + res.reason, 'hint');
      return;
    }
    // Ubuntu 會把預設閘道顯示成 _gateway；其他的站沒有反解，名稱就是位址
    const gw = out && out.iface && out.iface.rt ? out.iface.rt.gw : null;
    const nm = (ip) => (v6 ? (numeric ? fmtIp6(ip) : `${fmtIp6(ip)} (${fmtIp6(ip)})`) : numeric ? fmtIp(ip) : `${ip === gw ? '_gateway' : fmtIp(ip)} (${fmtIp(ip)})`);
    const dstName = numeric ? a : `${named ? target : a} (${a})`;
    const row = (n, text, cls) => print(`${String(n).padStart(2)} ${text}`, cls);
    // 目的地和自己在同一個網段，卻問不到它的 MAC：三秒之後核心自己回報 Host Unreachable（來源是自己的位址）
    if (local && !res.silent && (v6 ? res.failCode === 'H' : /^ARP 沒有回應/.test(res.reason || ''))) {
      const me = v6 ? (res.srcIp != null ? fmtIp6(res.srcIp) : a) : fmtIp(mine);
      row(first, ` ${numeric ? me : `${dev.name.replace(/\s+/g, '-')} (${me})`}  3052.345 ms !H  3052.312 ms !H  3052.284 ms !H`, 'bad');
      print('  ↳ ' + noMacWhy(dev, dst, v6), 'hint');
      print('  ↳ ' + res.reason, 'hint');
      return;
    }
    // traceroute 2.1 的記號：code 9 / 10 / 13（prohibited）是 !X、2 是 !P；IPv6 的 1 是 !X，其他沒有名字的照印號碼 !<5>
    const MARK = { N: '!N', H: '!H', A: '!X', NP: '!X', HP: '!X', PR: '!P', PF: '!<5>', RR: '!<6>' };
    let mark = null, firstIsp = 0, lastIsp = 0, lost = null;
    for (const x of t.rows) {
      const ans = x.probes.filter((p) => p.from != null);
      if (x.isp) { firstIsp ||= x.ttl; lastIsp = x.ttl; }
      // 括號裡的設備名稱是遊戲加的註解：真的 traceroute 只有位址（查得到反解的才有名稱）
      if (!ans.length) {
        if (!x.isp && !x.noIp && x.why && !lost && !(t.stuck && x === t.rows[t.rows.length - 1])) lost = x;
        row(x.ttl, ' ' + Array(nq).fill('*').join(' ') + (x.noIp ? `  （VPN 通道裡的那一站：${name(x.dev)}）` : ''), t.stuck && x === t.rows[t.rows.length - 1] ? 'bad' : undefined);
        continue;
      }
      // 和真的一樣：每一個探測封包前面一個空白；位址換了才再印一次；沒有回答的印 *
      let prev = null, text = '';
      for (const p of x.probes) {
        if (p.from == null) { text += ' *'; continue; }
        if (p.from !== prev) text += ' ' + (p.reached ? dstName : nm(p.from));
        prev = p.from;
        text += `  ${p.ms.toFixed(3)} ms${p.code ? ' ' + MARK[p.code] : ''}`;
      }
      const hit = ans.some((p) => p.reached), m = ans.find((p) => p.code);
      if (m) mark = m;
      const note = hit ? '' : x.isp ? (x.ttl === firstIsp && res.isp && res.isp.edge === ans[0].from ? '  （業者的閘道）' : '') : `  （${name(ans[0].dev)}）`;
      row(x.ttl, text + note, hit ? 'ok' : m ? 'bad' : undefined);
    }
    const last = t.rows.length ? t.rows[t.rows.length - 1].ttl : first - 1;
    if (lastIsp > firstIsp) print(`  ↳ 第 ${firstIsp}–${lastIsp} 站在網際網路上：業者與上游骨幹的路由器。${v6 ? '3fff:… 是保留給文件用的位址（RFC 9637），這裡代表骨幹路由器的全域位址' : '100.64.x.x 是電信業者內部共用的位址（RFC 6598）'}，「* * *」是那一站不回應 traceroute — 都很常見，不代表不通`, 'hint');
    if (lost) print(`  ↳ 第 ${lost.ttl} 站的 * * *：探測封包到了那一站，它回的錯誤訊息卻沒有回到這裡 —— ${lost.why}`, 'hint');
    if (t.reached) {
      // 目的地是 IOS 的設備：它的 ICMP unreachable 有速率限制，中間那一個探測封包得不到回答
      if (t.rows[t.rows.length - 1].probes.some((p) => p.from == null)) print('  ↳ 最後一站中間的 *：目的地（Cisco IOS）的 ICMP unreachable 有速率限制（預設 500 毫秒一個），緊接著送的那個探測封包沒有得到回答 —— 不是掉封包', 'hint');
      return;
    }
    if (mark) {
      const code = MARK[mark.code];
      print(`  ↳ ${code}：${unrWhy(mark.code, v6)}`, 'hint');
      print('  ↳ ' + res.reason, 'hint');
    } else if (t.stuck) {
      // 探測封包在同一個地方被默默丟掉：之後每一站都一樣（真的 traceroute 會一站一站等到逾時，一直印到最後一站）
      for (let n = last + 1; n <= Math.min(max, last + 2); n++) row(n, ' ' + Array(nq).fill('*').join(' '), 'bad');
      if (last + 2 < max) print(`  ↳ 之後一直到第 ${max} 站都是 * * *：真的 traceroute 每一站都要等到逾時才換下一站，這裡省略`, 'hint');
      print('  ↳ ' + res.reason, 'hint');
    } else if (last >= max) print(t.looped ? `  ↳ 走了 ${max} 站還沒到：同樣的幾台路由器一再出現，就是路由迴圈 —— 封包在它們之間繞到 TTL 用完` : `  ↳ 走了 ${max} 站還沒到（-m 可以調整最多幾站，預設 30）`, 'hint');
    // 預設的探測封包是 UDP：只放行 ping 的防火牆 / ACL 會把它擋掉
    if (method === 'udp' && (t.stuck || (mark && ADMIN_UNR.includes(mark.code)))) {
      const icmp = v6 ? transact6(st(), dev.id, dst, { quiet: true }) : transact(st(), dev.id, { proto: 'icmp', dst, quiet: true });
      if (icmp.ok) print(`  ↳ ping 得到 ${a}，traceroute 卻走不完：traceroute 預設送的是 UDP（目的埠 33434 起），路上的防火牆或 ACL 只放行了 ICMP。加 -I 改用 ICMP Echo（traceroute -I ${named ? target : a}），或 sudo traceroute -T -p 443 用 TCP SYN`, 'hint');
    }
  }

  /** ping（iputils）。ping -M do -s 1472 <IP>：-s 是資料的大小（IP 封包再多 28 位元組），-M do 設 DF 不可分段；-t 是送出去的 TTL（IPv6 的 Hop Limit） */
  function pingCmd(c, args, line, sudo) {
    // 選項照 iputils 20240117 的 getopt（ui/term-ping.js）：-c4、-qc3、寫在目的地後面都可以；寫錯照實機的訊息與結束狀態
    const pp = parsePing(args);
    for (const w of pp.warn || []) print(w, 'warn');
    if (pp.warn && pp.warn.length) setCode(null); // 只是警告：ping 照樣跑，結束狀態看之後
    if (pp.version) { for (const l of PING_VERSION) print(l, 'pre'); setCode(0); return; }
    if (pp.fail) {
      for (const l of pp.fail.lines) print(l, /^ping: /.test(l) ? 'bad' : 'pre stderr');
      setCode(pp.fail.code);
      if (pp.fail.lines.length > 2 && !app.pingUsageTold) { app.pingUsageTold = true; print('  ↳ iputils 的 ping 沒有 -h / --help：不認得的選項都是把 usage 印到 stderr，結束狀態 2。用法也可以看 man ping', 'hint'); }
      return;
    }
    const o = pp.o, target = pp.target, data = o.size, dataLen = data ?? 56, df = o.pmtu === 'do', count = o.count, limit = o.deadline || null, quiet = o.quiet, ttl = o.ttl;
    // sudo 才能用比 2 ms 還短的間隔（-f 沒有給 -i 是 0）；模擬最快 2 ms 一個
    const ivMs = o.everyMs != null ? o.everyMs : o.flood ? 0 : 1000, every = Math.max(0.002, ivMs / 1000);
    if (!target) { print('ping: usage error: Destination address required', 'bad'); setCode(1); return; }
    if (data != null && data > 65507) { print(`ping: invalid argument: '${o.sizeArg}': out of range: 0 <= value <= 65507`, 'bad'); setCode(1); return; }
    if (pp.ops.length > 1 && !app.pingRouteTold) { app.pingRouteTold = true; print(`  ↳ 寫了 ${pp.ops.length} 個位址：最後一個（${target}）才是目的地，前面的是要經過的路由器（IPv4 的 loose source route）—— 這裡沒有模擬 source route，直接 ping ${target}`, 'hint'); }
    if (pp.ignored.length) { const nw = pp.ignored.filter((x) => !(app.pingIgnTold ||= new Set()).has(x)); if (nw.length) { nw.forEach((x) => app.pingIgnTold.add(x)); print(`  ↳ ${nw.map((x) => '-' + x).join('、')}：真的 ping 認得這個選項，這裡沒有模擬它的效果，照一般的 ping 送`, 'hint'); } }
    const fam = o.fam || (c.endsWith('6') ? 6 : 0);
    const named = !!target && !target.includes(':') && parseIp(target) == null;
    const r6 = named && fam !== 4 && st().v6 && (fam === 6 || dev.ifaces.some((i) => i.rt.v6 && i.rt.v6.addrs.length)) ? resolveName(st(), dev.id, target, 0, { type: 'AAAA' }) : null;
    // ping：送第一個封包（場景裡播這一個的動畫），之後照模擬時鐘一秒一個（ui/jobs.js），到 Ctrl+C、送滿 -c 或 -w 的期限為止
    const start = (spec, head, pre, note) => {
      // ping4_run 設 socket 的選項、setup() 檢查間隔：名稱解析之後、送第一個封包之前
      if (ttl === 0 && spec.fam === 4) { print('ping: cannot set unicast time-to-live: Invalid argument', 'bad'); setCode(2); return; }
      if (!sudo && ivMs < 2) { print('ping: cannot flood, minimal interval for user must be >= 2 ms, use -i 0.002 (or higher)', 'bad'); setCode(2); if (!app.floodTold) { app.floodTold = true; print('  ↳ 一般使用者最快 2 ms 送一個（-i 0.002）；更快或 -f（flood）要 sudo', 'hint'); } return; }
      if (o.flood && !app.pingFloodTold) { app.pingFloodTold = true; print('  ↳ -f（flood）的輸出（送一個印一個 .、收到回覆就擦掉）沒有模擬：照一般的 ping 送，最快 2 ms 一個', 'hint'); }
      const job = pingStart(st(), dev.id, { ...spec, size: dataLen, df, ...(o.pmtu ? { pmtu: o.pmtu } : {}), count, every, limit, quiet, linger: o.linger, numeric: o.numeric, stamp: !!o.timestamps, outstanding: !!o.outstanding, ...(ttl ? { ttl } : {}) });
      const first = pingStep(st(), job);
      app.showTrace(`${dev.name}> ${line}`, [...pre.log, ...first.res.log], [...pre.hops, ...first.res.hops], first.res);
      if (note) print(note, 'hint');
      if (first.fatal) { for (const l of first.lines) print(l.t, l.c); print('  ↳ ' + first.res.reason, 'hint'); return; }
      print(head);
      for (const l of first.lines) print(l.t, l.c);
      if (pingOver(st(), job)) { for (const l of pingEnd(job)) print(l.t, l.c); setCode(pingExit(job)); return; }
      (app.jobs ||= {})[dev.id] = job;
      if (!count && !limit && !app.pingTold) { app.pingTold = true; print('  ↳ ping 會一直送到按 Ctrl+C 為止（真的終端機也是）；只要送幾個就加 -c，例如 ping -c 4 8.8.8.8。它在跑的時候可以去改別台設備，回來看哪幾個封包掉了', 'hint'); }
      if (app.paused) print('  ↳ 模擬時間暫停中：按上方的繼續，下一個封包才會送出去', 'hint');
    };
    if (named && fam === 6 && !(r6 && r6.ok)) { print(`ping: ${target}: ${r6 ? gaiText(r6) : 'Name or service not known'}`, 'bad'); print('  ↳ ' + (r6 ? r6.reason : '這台電腦沒有 IPv6'), 'hint'); return; }
    if (target.includes(':') || (r6 && r6.ok)) {
      // ── IPv6 ──
      const d6 = r6 && r6.ok ? r6.ip6 : parseIp6(target);
      if (d6 == null) { print(`ping: ${target}: Name or service not known`, 'bad'); print('  ↳ IPv6 位址的格式不正確', 'hint'); return; }
      const a6 = fmtIp6(d6), why6 = r6 && r6.ok && fam !== 6 ? `  ↳ ${target} 有 AAAA 記錄，這台電腦也有 IPv6 位址，所以用 IPv6；要用 IPv4 請加 -4` : '';
      start({ fam: 6, dst: d6, name: named ? target : a6 }, `PING ${named ? target : a6}(${a6}) ${dataLen} data bytes`, r6 || { log: [], hops: [] }, why6);
      return;
    }
    // ── IPv4 ──
    const r = resolve(target);
    if (!r.ok) { print(`ping: ${target}: ${eaiAgain(r) ? 'Temporary failure in name resolution' : 'Name or service not known'}`, 'bad'); print('  ↳ ' + r.reason, 'hint'); return; }
    const ip = fmtIp(r.ip);
    start({ fam: 4, dst: r.ip, name: target }, `PING ${target} (${ip}) ${dataLen}(${dataLen + 28}) bytes of data.`, r);
  }

  /**
   * curl 的 HTTP / HTTPS（照 curl 8.5.0，選項與伺服器的回應在 ui/term-curl.js）：預設只印網頁本身；-i 前面加狀態列與標頭、-I 只要標頭（HEAD）、
   * -v 把連線的過程與要求 / 回應的標頭（* > <）印在 stderr。-o 檔名 / -O 存成家目錄的檔案，這時 stdout 不是終端機：stderr 印進度表（-s 才不印）。
   * -f 遇到 4xx / 5xx 是 (22)、-L 跟著 301 轉過去、-w 印這次傳輸的數值。回傳 false：被 Ctrl+C 打斷
   */
  async function webCurl(args0) {
    const P = parseCurl(args0);
    for (const e of P.err) print(e, 'bad');
    if (P.err.length) { setCode(2); return undefined; }
    const o = P.o;
    if (o.version) { CURL_VERSION.forEach((l) => print(l, 'pre')); return undefined; }
    if (o.help || o.manual) { CURL_HELP.forEach((l) => print(l, 'pre')); return undefined; }
    if (P.skipped.length) print(`  ↳ 這個模擬的 curl 沒有做 ${P.skipped.join('、')}：照沒有${P.skipped.length > 1 ? '這些' : '這個'}選項執行`, 'hint');
    const method0 = o.method ? o.method.toUpperCase() : o.head ? 'HEAD' : o.data.length && !o.get ? 'POST' : 'GET';
    const now = () => SIM_EPOCH + (st().clock || 0) * 1000;
    for (let i = 0; i < P.urls.length; i++) {
      let u = P.urls[i];
      if (o.get && o.data.length) u += (u.includes('?') ? '&' : '?') + o.data.join('&');
      // --retry（curl 8.5.0 的 post_per_transfer）：暫時性的錯誤才再試；每一次失敗都印自己的 curl: (N)，接著 Warning: Problem …；
      // 等的時間第一次 1 秒、之後加倍（--retry-delay 固定），HTTP 的錯誤有 Retry-After 就照它；--retry-max-time 從第一次開始算；
      // 警告寫到 stderr（-s 就不印）；-w 只在最後一次印；結束狀態是最後一次的
      let left = Math.floor(+o.retry || 0), sleep = o.retryDelay != null ? +o.retryDelay * 1000 : RETRY_SLEEP_DEFAULT, attempt = 0;
      const t0 = st().clock || 0, maxT = +o.retryMaxTime || 0, scheme = ((/^([a-z][a-z0-9+.-]*):\/\//i.exec(u) || [])[1] || 'http').toLowerCase();
      const ctx = { method: method0, out: i === 0 ? o.out : null, secs: P.secs, by: P.by, now, holdWo: left > 0 };
      const before = tap ? tap.code : null;
      for (;;) {
        if (tap) { tap.code = null; tap.hushHints = attempt > 0; }
        curlLast = {};
        ctx.wo = null;
        const r = await curlOne(u, o, ctx);
        if (tap) tap.hushHints = false;
        if (r === false) return false;
        const code = (tap && tap.code) || 0;
        const why = left > 0 && (!maxT || (st().clock || 0) - t0 < maxT) ? retryWhy(code, curlLast, o, scheme) : null;
        if (left > 0 && code === 7 && !why && !app.retryRefTold) { app.retryRefTold = true; print(curlLast.errno === 'refused' ? '  ↳ 連線被拒絕（7）不算暫時性的錯誤：--retry 不會再試。要連這種也再試，加 --retry-connrefused（或 --retry-all-errors）' : '  ↳ 連不上（7）不算暫時性的錯誤：--retry 不會再試（--retry-all-errors 才會）', 'hint'); }
        if (!why) break;
        let ms = sleep;
        if (why === ': HTTP error' && curlLast.retryAfter) {
          if (maxT && (st().clock || 0) - t0 + curlLast.retryAfter > maxT) {
            if (!o.silent) voutf('Warning: ', 'The Retry-After: time would make this command line exceed the maximum allowed time for retries.').forEach((l) => print(l, 'warn stderr'));
            break;
          }
          ms = curlLast.retryAfter * 1000;
        }
        if (!o.silent) voutf('Warning: ', `Problem ${why}. Will retry in ${Math.floor(ms / 1000)} seconds. ${left} retries left.`).forEach((l) => print(l, 'warn stderr'));
        left--;
        if (o.retryDelay == null) sleep = Math.min(sleep * 2, RETRY_SLEEP_MAX);
        // -o 的檔案：截回這次開始寫之前的長度（說一聲只在 -v / --trace 的時候：notef）
        if (curlLast.wrote && o.verbose && !o.silent) print(`Note: Throwing away ${curlLast.wrote} bytes`, 'warn stderr');
        if (!app.retryTold) { app.retryTold = true; print('  ↳ --retry：逾時、DNS 查不到、HTTP 408 / 429 / 500 / 502 / 503 / 504 這些「暫時性的錯誤」才再試；第一次等 1 秒，之後每次加倍（最多 10 分鐘），--retry-delay 固定等幾秒；每一次失敗都印自己的錯誤，結束狀態是最後一次的', 'hint'); }
        attempt++;
        if ((await sleepSim(ms / 1000)).aborted) return false;
      }
      if (tap && tap.code == null) tap.code = before;
      if (ctx.wo) ctx.wo();
    }
    return undefined;
  }

  /** 一個網址：連線、送出要求、照選項把回應印出來或存起來；跟著轉址（-L）的時候自己再呼叫一次 */
  async function curlOne(u0, o, ctx0, hop = 0, acc = { redirs: 0, t: 0 }) {
    const U = parseUrl(u0), verbose = !!o.verbose;
    const ecode = () => (tap && tap.code) || 0;
    const toFile = !!(ctx0.out && ctx0.out !== '-') || !!o.remoteName, toTty = !piped() && !toFile;
    const meterOn = !o.silent && !o.noMeter && !toTty;
    // -w：不管成功失敗，傳輸結束都印（連不上的話 http_code 是 000）
    const zero = () => { if (meterOn && !acc.line) { acc.line = true; curlMeter(0, acc.t, o.bar, false).forEach((l) => print(l, 'pre')); } };
    const done = (v = {}) => {
      zero();
      if (v.code != null) {
        curlLast.http = v.code;
        const ra = (v.headers || []).find(([k]) => /^retry-after$/i.test(k));
        curlLast.retryAfter = ra && /^\d+$/.test(String(ra[1]).trim()) ? +String(ra[1]).trim() : 0;
      }
      if (o.writeOut == null) return undefined;
      // -w 是傳輸「真的結束」才印（ourWriteOut 在 post_per_transfer 的 noretry 後面）：--retry 再試的那幾次不印
      const show = () => {
        const w = writeOut(o.writeOut, { exitcode: ecode(), url: u0, url_effective: U.url || u0, method: ctx0.method, scheme: U.scheme, host: U.host, path: U.path, time_total: acc.t, ...v });
        w.err.forEach((l) => print(l, 'bad'));
        // -w 的格式最後沒有 \n：下一個輸出（或提示字元）接在同一行（真的 curl 也是，所以大家都寫 -w "%{http_code}\n"）
        w.out.forEach((l, k) => print(l, w.open && k === w.out.length - 1 ? 'pre nonl' : 'pre'));
      };
      if (ctx0.holdWo) ctx0.wo = show; else show();
      return undefined;
    };
    if (U.err) { print(`curl: (${U.err}) ${U.msg}`, 'bad'); return done(); }
    // -O：檔名是網址最後一段；網址以 / 結尾就沒有檔名（連線之前就失敗）
    if (o.remoteName && !(ctx0.out && ctx0.out !== '-') && !U.path.replace(/\?.*$/, '').split('/').pop()) { print('curl: Remote file name has no length!', 'bad'); setCode(23); return o.writeOut == null ? undefined : done(); }
    // 進度表：傳輸一開始就印標頭；之後失敗的話，錯誤訊息之前留下 0 的那一行
    if (meterOn && !acc.head) { acc.head = true; if (!ctx0.headOut) meterHead(o.bar).forEach((l) => print(l, 'pre')); ctx0.headOut = true; if (tap) tap.beforeErr = zero; }
    const { host, port, https } = U, isName = parseIp(host) == null && parseIp6(host) == null;
    const shownHost = U.v6lit ? `[${host}]` : host;
    let x = null, res = null, r = null, w = { waited: 0 }, cid = null;
    // ── 連線 ──
    if (/^(localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(host)) {
      // 自己連自己（loopback）：Docker 發佈的埠（docker-proxy 收下）、或這台自己在聽的服務。
      // localhost 有兩個位址，curl 先試 ::1；docker-proxy 只聽 IPv4（docker ps 上是 0.0.0.0:埠），主機自己的服務兩種都聽
      const L = loopServe(dev, port), v4lo = host === '::1' ? null : host === 'localhost' ? '127.0.0.1' : host;
      const lport = () => 32768 + ((port * 7919 + acc.redirs * 131 + (st().clock || 0)) % 28000);
      if (verbose && host === 'localhost') { print(`* Host localhost:${port} was resolved.`, 'dim'); print('* IPv6: ::1', 'dim'); print('* IPv4: 127.0.0.1', 'dim'); }
      let via = null;
      if (host === 'localhost' || host === '::1') {
        if (verbose) print(`*   Trying [::1]:${port}...`, 'dim');
        if (L.up6) via = '::1';
        else if (verbose) print(`* connect to ::1 port ${port} from ::1 port ${lport()} failed: Connection refused`, 'dim');
      }
      if (!via && v4lo) {
        if (verbose) print(`*   Trying ${v4lo}:${port}...`, 'dim');
        if (L.up4) via = v4lo;
        else if (verbose) print(`* connect to ${v4lo} port ${port} from 127.0.0.1 port ${lport()} failed: Connection refused`, 'dim');
      }
      if (!via) {
        print(`curl: (7) Failed to connect to ${host} port ${port} after 0 ms: Couldn't connect to server`, 'bad');
        print(`  ↳ Connection refused${L.dk && !(host === '::1' && L.up4) ? '（curl 不印原因，加 -v 才看得到）' : ''}：${loopWhy(L, port, host)}`, 'hint');
        return done({ remote_ip: host === '::1' ? '::1' : v4lo || '', remote_port: port });
      }
      if (verbose) print(`* Connected to ${host} (${via}) port ${port}`, 'dim');
      x = L.x;
      r = { lo: via };
      res = { ok: true, hops: [] };
    } else {
      let spec;
      // 明文的 HTTP：連線先不關（keep），要求與回應組好之後才真的送（httpExchange），封包裡就是那些文字。HTTPS 照舊：交握之後一個裝滿的區段（伺服器的憑證那一包）
      if (!https) cid = 'c' + (st().dyn.cseq = (st().dyn.cseq || 0) + 1);
      const kp = cid ? { keep: cid } : {};
      if (!isName && parseIp6(host) != null) {
        // 網址裡直接寫 IPv6 位址（http://[2001:db8::10]/）
        const d6 = parseIp6(host);
        spec = { proto: 'tcp', dport: port, ...kp };
        res = transact6(st(), dev.id, d6, spec);
        r = { ip6: d6 };
        app.showTrace(`${dev.name}> curl ${u0}`, res.log, res.hops, res);
      } else if (isName && st().v6 && !o.v4) {
        // 雙協定：先試 IPv6，連不上就改用 IPv4（Happy Eyeballs）
        const ds = dualStack(st(), dev.id, host, { proto: 'tcp', dport: port, happy: true, ...kp });
        if (!ds.res) { print(`curl: (6) Could not resolve host: ${host}`, 'bad'); print('  ↳ ' + ds.reason, 'hint'); app.showTrace(`${dev.name}> curl ${u0}`, ds.log, ds.hops, ds); return done(); }
        res = ds.res;
        r = { ip: ds.family === 4 ? ds.ip : null, ip6: ds.family === 6 ? ds.ip6 : null, v4: ds.ip, v6: ds.ip6 };
        spec = ds.family === 6 ? { proto: 'tcp', dport: port, ...kp } : { proto: 'tcp', dst: ds.ip, dport: port, ...kp };
        app.showTrace(`${dev.name}> curl ${u0}`, ds.log, ds.hops, res);
        if (verbose) { print(`* Host ${host}:${port} was resolved.`, 'dim'); print(`* IPv6: ${ds.ip6 != null ? fmtIp6(ds.ip6) : '(none)'}`, 'dim'); print(`* IPv4: ${ds.ip != null ? fmtIp(ds.ip) : '(none)'}`, 'dim'); }
        if (ds.fallback && verbose) { print(`*   Trying [${fmtIp6(ds.ip6)}]:${port}...`, 'dim'); }
        if (ds.fallback) print(`（Happy Eyeballs：先試 IPv6 [${fmtIp6(ds.ip6)}] 沒有回應：${ds.fallback}。250 毫秒後改用 IPv4${res.ok ? ' 才連上，所以感覺「卡一下」' : ''}）`, 'hint');
      } else {
        r = resolve(host);
        if (!r.ok) { print(`curl: (6) Could not resolve host: ${host}`, 'bad'); print('  ↳ ' + r.reason, 'hint'); return done(); }
        if (verbose && isName) { print(`* Host ${host}:${port} was resolved.`, 'dim'); print('* IPv6: (none)', 'dim'); print(`* IPv4: ${fmtIp(r.ip)}`, 'dim'); }
        spec = { proto: 'tcp', dst: r.ip, dport: port, ...(isName ? { host } : {}), ...kp };
        res = transact(st(), dev.id, spec);
        app.showTrace(`${dev.name}> curl ${u0}`, [...r.log, ...res.log], [...r.hops, ...res.hops], res);
      }
      const v6 = r.ip6 != null, shown = v6 ? fmtIp6(r.ip6) : fmtIp(r.ip);
      if (verbose) print(`*   Trying ${v6 ? `[${shown}]` : shown}:${port}...`, 'dim');
      // SYN 沒有回答：curl 沒有自己的期限，就這樣等核心重送到放棄（兩種協定都卡住的話，這裡只重送最後試的那一種）
      w = await waitConn(res, { v6, dst: r.ip6, spec, timeout: ctx0.secs, by: ctx0.by, opt: `curl --connect-timeout 3 ${u0}`, title: `${dev.name}> curl ${u0}` });
      if (w.aborted) return false;
      res = w.res;
      acc.t += w.waited || 0;
      // FortiGate 的網頁過濾：HTTP 收到一頁封鎖頁面，HTTPS（沒有解密）只能把連線重設
      if (!res.ok && res.wfBlock) {
        if (!res.wfBlock.http) { print('curl: (35) Recv failure: Connection reset by peer', 'bad'); print('  ↳ ' + res.reason, 'hint'); return done(); }
        x = { kind: 'block', reason: res.reason, cat: res.wfBlock.cat };
      } else if (!res.ok && res.phase === 'data') {
        // 連線建立了、要求也送出去了，但是伺服器回的大封包一直過不來：curl 就這樣等下去（這裡等 30 秒）
        if (verbose) print(`* Connected to ${host} (${shown}) port ${port}`, 'dim');
        print('curl: (28) Operation timed out after 30001 milliseconds with 0 bytes received', 'bad');
        print('  ↳ TCP 連線有建立起來（SYN、SYN-ACK、ACK 都很小），卡住的是後面裝滿的資料封包', 'hint');
        print('  ↳ ' + res.reason, 'hint');
        acc.t += 30;
        return done();
      } else if (!res.ok) {
        // 連線建立之後被重設是 (56)；收到 RST 或 ICMP 錯誤訊息是 (7)；什麼都沒收到、等到逾時是 (28)
        curlFail(res, w, { host, shown, port, v6, verbose });
        return done({ remote_ip: shown, remote_port: port });
      }
      if (verbose) print(`* Connected to ${host} (${shown}) port ${port}`, 'dim');
      // 回答的是誰：Docker 主機發佈的埠是容器裡的程式，其他是那台的網站
      if (!x) x = serverFor(st(), res, port, r.ip, host);
    }
    const v6 = r.lo ? r.lo.includes(':') : r.ip6 != null, remoteIp = r.lo || (v6 ? fmtIp6(r.ip6) : fmtIp(r.ip));
    const speaks = x.kind === 'ctr' ? ctrSpeaks(x.image) : 'http';
    // ALPN（lib/vtls/vtls.c、openssl.c）：https 預設提 h2 與 http/1.1，--http1.1 只提 http/1.1；伺服器照自己的順序挑（跟 nmap 的 tls-alpn 同一份設定），
    // 沒有設 ALPN 的不回（curl 就用 HTTP/1.1）。容器裡只有 Portainer 講 TLS（net/http 關掉了 HTTP/2，只有 http/1.1）
    const offers = o.http11 ? ['http/1.1'] : ['h2', 'http/1.1'], offerLine = `* ALPN: curl offers ${offers.join(',')}`;
    const alpn0 = !https ? undefined : x.kind === 'ctr' ? 'http/1.1' : tlsAlpn(st(), res && res.responder, r && r.ip, port, offers);
    const alpn = alpn0 === undefined || alpn0 === 'alert' ? 'http/1.1' : alpn0, h2 = https && alpn === 'h2';
    const acceptLine = alpn ? `* ALPN: server accepted ${alpn}` : '* ALPN: server did not agree on a protocol. Uses default.';
    // 交握完 cf-https-connect.c 印用哪一版（https 一定有這一行）
    const usingLine = h2 ? '* using HTTP/2' : '* using HTTP/1.x';
    // ── 協定和連接埠對不上：明文的 HTTP 送到 443（nginx 回 400）、TLS 送到 80 ──
    let plain443 = false;
    if (!https && port === 443 && x.kind !== 'block' && x.kind !== 'ctr' && x.kind !== 'reset') plain443 = true;
    if (https && x.kind === 'ctr' && speaks !== 'https') {
      // TLS 送到不講 TLS 的程式：nginx 回的明文錯誤頁、MySQL 的問候封包都不是 TLS 的格式；PostgreSQL 直接關掉連線
      if (verbose) [offerLine, '* TLSv1.3 (OUT), TLS handshake, Client hello (1):', '*  CAfile: /etc/ssl/certs/ca-certificates.crt', '*  CApath: /etc/ssl/certs'].forEach((l) => print(l, 'dim'));
      print(speaks === 'postgres' ? `curl: (35) OpenSSL SSL_connect: SSL_ERROR_SYSCALL in connection to ${host}:${port} ` : 'curl: (35) OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number', 'bad');
      print(`  ↳ 容器 ${x.image} 在 ${port} 講的不是 TLS：${speaks === 'http' ? '要用 http://' : '它根本不是網頁伺服器'}`, 'hint');
      return done({ remote_ip: remoteIp, remote_port: port });
    }
    if (https && port === 80 && x.kind !== 'ctr') { print('curl: (35) OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number', 'bad'); print('  ↳ 80 是明文的 HTTP：要用 https:// 就連 443，或把網址改成 http://', 'hint'); return done({ remote_ip: remoteIp, remote_port: port }); }
    // ── TLS：交握、驗證憑證（-k 略過） ──
    let tls13 = false;
    if (https && x.kind === 'ctr') {
      // Portainer 第一次啟動自己產生的憑證：自己簽給自己，系統的 CA 清單裡沒有它
      if (verbose) [offerLine, '* TLSv1.3 (OUT), TLS handshake, Client hello (1):', '*  CAfile: /etc/ssl/certs/ca-certificates.crt', '*  CApath: /etc/ssl/certs', '* TLSv1.3 (IN), TLS handshake, Server hello (2):', '* TLSv1.3 (IN), TLS handshake, Encrypted Extensions (8):', '* TLSv1.3 (IN), TLS handshake, Certificate (11):'].forEach((l) => print(l, 'dim'));
      if (!o.insecure) {
        if (verbose) ['* TLSv1.3 (OUT), TLS alert, unknown CA (560):', '* SSL certificate problem: self-signed certificate', '* Closing connection'].forEach((l) => print(l, 'dim'));
        print('curl: (60) SSL certificate problem: self-signed certificate', 'bad');
        print('More details here: https://curl.se/docs/sslcerts.html', 'dim'); print('', 'dim'); ['curl failed to verify the legitimacy of the server and therefore could not', 'establish a secure connection to it. To learn more about this situation and', 'how to fix it, please visit the web page mentioned above.'].forEach((l) => print(l, 'dim'));
        print('  ↳ Portainer 第一次啟動時自己產生的憑證（自己簽的）：瀏覽器也會警告。測試用 -k 略過，正式的做法是換成公司 CA 簽的憑證', 'hint');
        return done({ remote_ip: remoteIp, remote_port: port });
      }
      if (verbose) ['* TLSv1.3 (IN), TLS handshake, CERT verify (15):', '* TLSv1.3 (IN), TLS handshake, Finished (20):', '* TLSv1.3 (OUT), TLS change cipher, Change cipher spec (1):', '* TLSv1.3 (OUT), TLS handshake, Finished (20):', '* SSL connection using TLSv1.3 / TLS_AES_128_GCM_SHA256 / X25519 / RSASSA-PSS', acceptLine, '* Server certificate:', `*  subject: ${dnLine(subjectDn(portainerCert()))}`, `*  start date: ${asn1Date(portainerCert().from)}`, `*  expire date: ${asn1Date(portainerCert().to)}`, `*  issuer: ${dnLine(issuerDn(portainerCert()))}`, '*  SSL certificate verify result: self-signed certificate (18), continuing anyway.', usingLine].forEach((l) => print(l, 'dim'));
      acc.t += 0.004;
      tls13 = true;
    }
    if (https && x.kind !== 'docker' && x.kind !== 'ctr' && x.kind !== 'reset' && x.srv !== undefined) {
      const t = tlsCheck(st(), dev, x.srv, host, res.deep && st().devices[res.deep.dev], { aia: false, ip: remoteIp });
      if (verbose) {
        [offerLine, '* TLSv1.3 (OUT), TLS handshake, Client hello (1):', '*  CAfile: /etc/ssl/certs/ca-certificates.crt', '*  CApath: /etc/ssl/certs', '* TLSv1.3 (IN), TLS handshake, Server hello (2):',
          '* TLSv1.3 (IN), TLS handshake, Encrypted Extensions (8):', '* TLSv1.3 (IN), TLS handshake, Certificate (11):'].forEach((l) => print(l, 'dim'));
      }
      if (!t.ok && !o.insecure) {
        if (verbose && /no alternative/.test(t.msg) && t.cert) {
          // 憑證鏈本身沒問題、交握完成了，curl 才比對名稱：先印出憑證的內容，比對不到就關掉連線
          ['* TLSv1.3 (IN), TLS handshake, CERT verify (15):', '* TLSv1.3 (IN), TLS handshake, Finished (20):', '* TLSv1.3 (OUT), TLS change cipher, Change cipher spec (1):', '* TLSv1.3 (OUT), TLS handshake, Finished (20):',
            sslUsing(x, t.cert), acceptLine, '* Server certificate:', `*  subject: ${dnLine(subjectDn(t.cert))}`, `*  start date: ${asn1Date(t.cert.from)}`, `*  expire date: ${asn1Date(t.cert.to)}`,
            `*  subjectAltName does not match ${host}`, `* ${t.msg}`, '* Closing connection'].forEach((l) => print(l, 'dim'));
        } else if (verbose) {
          // 憑證鏈驗證失敗（過期、不認得的 CA、自簽）：OpenSSL 在交握中途就送出 alert
          print(`* TLSv1.3 (OUT), TLS alert, ${/expired/.test(t.msg) ? 'certificate expired (557)' : /revoked/.test(t.msg) ? 'certificate revoked (556)' : 'unknown CA (560)'}:`, 'dim'); print(`* ${t.msg}`, 'dim'); print('* Closing connection', 'dim');
        }
        print(`curl: (${t.code}) ${t.msg}`, 'bad');
        if (t.code === 60) { print('More details here: https://curl.se/docs/sslcerts.html', 'dim'); print('', 'dim'); ['curl failed to verify the legitimacy of the server and therefore could not', 'establish a secure connection to it. To learn more about this situation and', 'how to fix it, please visit the web page mentioned above.'].forEach((l) => print(l, 'dim')); }
        print('  ↳ ' + t.why, 'hint');
        return done({ remote_ip: remoteIp, remote_port: port });
      }
      if (verbose && t.cert) {
        const X509 = /expired/.test(t.msg || '') ? 'certificate has expired (10)' : /self-signed certificate in/.test(t.msg || '') ? 'self-signed certificate in certificate chain (19)' : /self-signed/.test(t.msg || '') ? 'self-signed certificate (18)' : /revoked/.test(t.msg || '') ? 'certificate revoked (23)' : 'unable to get local issuer certificate (20)';
        ['* TLSv1.3 (IN), TLS handshake, CERT verify (15):', '* TLSv1.3 (IN), TLS handshake, Finished (20):', '* TLSv1.3 (OUT), TLS change cipher, Change cipher spec (1):', '* TLSv1.3 (OUT), TLS handshake, Finished (20):',
          sslUsing(x, t.cert), acceptLine, '* Server certificate:', `*  subject: ${dnLine(subjectDn(t.cert))}`, `*  start date: ${asn1Date(t.cert.from)}`, `*  expire date: ${asn1Date(t.cert.to)}`,
          // curl 的 ossl_verifyhost：名稱比對到印出 SAN 裡比對到的那一個（萬用字元就是 *.wikipedia.org 這樣），IP 比對到（SAN 的 iPAddress）印「matched cert's IP address!」
          ...((san) => (san ? [/^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? `*  subjectAltName: host "${host}" matched cert's IP address!` : `*  subjectAltName: host "${host}" matched cert's "${san}"`] : []))(
            /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? (t.cert.san || [t.cert.cn]).find((n) => n === host) : (t.cert.san || [t.cert.cn]).find((n) => nameMatch(n, host))), `*  issuer: ${dnLine(issuerDn(t.cert))}`,
          t.ok ? '*  SSL certificate verify ok.' : `*  SSL certificate verify result: ${X509}, continuing anyway.`, usingLine].forEach((l) => print(l, 'dim'));
      }
      if (!t.ok) print(`（-k：略過憑證檢查。真正的問題還在：${t.why}）`, 'hint');
      acc.t += 0.004;
      tls13 = true;
    }
    // ── 要求 ──
    const method = ctx0.method, path = U.path;
    const custom = o.headers.map((hd) => hd.match(/^([^:\s]+):\s*(.*)$/)).filter(Boolean);
    const has = (n) => custom.some((m) => m[1].toLowerCase() === n.toLowerCase());
    const data = o.data.length && !o.get ? o.data.join('&') : null;
    const req = [`${method} ${path} HTTP/${h2 ? '2' : '1.1'}`,
      ...(has('Host') ? [] : [`Host: ${shownHost}${(https ? port !== 443 : port !== 80) ? ':' + port : ''}`]),
      ...(o.user ? [`Authorization: Basic ${btoa(unescape(encodeURIComponent(o.user.includes(':') ? o.user : o.user + ':')))}`] : []),
      ...(has('User-Agent') ? [] : [`User-Agent: ${o.ua || CURL_UA}`]), ...(has('Accept') ? [] : ['Accept: */*']),
      ...(o.compressed && !has('Accept-Encoding') ? ['Accept-Encoding: deflate, gzip, br, zstd'] : []), ...(o.referer ? [`Referer: ${o.referer}`] : []),
      // 明文的 --http2：要求升級成 h2c（lib/http2.c 的 Curl_http2_request_upgrade；SETTINGS 是 nghttp2 的那三個值，base64url）
      ...(o.http2 && !https ? ['Connection: Upgrade, HTTP2-Settings', 'Upgrade: h2c', 'HTTP2-Settings: AAMAAABkAAQAoAAAAAIAAAAA'] : []),
      ...custom.filter((m) => m[2] !== '').map((m) => `${m[1]}: ${m[2]}`),
      ...(data != null ? [`Content-Length: ${new TextEncoder().encode(data).length}`, ...(has('Content-Type') ? [] : ['Content-Type: application/x-www-form-urlencoded'])] : [])];
    if (verbose && h2) {
      // HTTP/2（lib/http2.c 的 h2_submit、lib/http.c 的 Curl_http_req_to_h2）：先列出這個串流送的標頭 —— 四個假標頭，
      // 其他的名稱改小寫照順序，Host（變成 :authority）與 Connection、Upgrade 這些連線用的不送
      const hd = req.slice(1).map((l) => { const i = l.indexOf(':'); return [l.slice(0, i).toLowerCase(), l.slice(i + 1).trim()]; });
      const authority = (hd.find(([k]) => k === 'host') || [])[1] ?? shownHost;
      print(`* [HTTP/2] [1] OPENED stream for ${U.url}`, 'dim');
      [[':method', method], [':scheme', 'https'], [':authority', authority], [':path', path], ...hd.filter(([k]) => !/^(host|upgrade|connection|keep-alive|proxy-connection|transfer-encoding)$/.test(k))]
        .forEach(([k, v]) => print(`* [HTTP/2] [1] [${k}: ${v}]`, 'dim'));
    }
    if (verbose) { req.forEach((l) => print('> ' + l, 'dim')); print('> ', 'dim'); }
    // TLS 1.3 的 NewSessionTicket：伺服器交握完就送，curl 送出要求之後、讀回應的第一個 SSL_read 才處理（lib/vtls/openssl.c 的 ssl_msg_type）；
    // 張數照那個程式。ossl_new_session_cb：第二張起 session cache 裡已經有前一張，印 old SSL session ID is stale 換掉
    if (verbose && tls13) {
      const n = tlsTickets(st(), res.responder, r.ip, port) ?? (x.kind === 'ctr' ? 1 : 2);
      for (let k = 0; k < n; k++) { print('* TLSv1.3 (IN), TLS handshake, Newsession Ticket (4):', 'dim'); if (k) print('* old SSL session ID is stale, removing', 'dim'); }
    }
    // ── 回應 ──
    const rep = replyFor(x, { host: shownHost, port, path, https, method, now: ctx0.now(), plain443, req: req.join('\r\n') });
    if (cid && res.ok) {
      // 要求（請求列、標頭、空行、-d 的資料）與回應（狀態列、標頭、空行、本體）都是真的封包：tcpdump -A、封包擷取看得到這些文字。
      // 回應比一個區段大才會卡在 PMTUD 黑洞（小的網頁過得去）；回的不是 HTTP（資料庫）的話只有要求，接著就關掉
      const reqText = req.join('\r\n') + '\r\n\r\n' + (data ?? '');
      const rspText = rep.fail ? '' : httpText(rep, method);
      const ex = httpExchange(st(), dev.id, { cid, to: res.responder, src: res.srcIp, sport: res.sport, dst: r.ip6 != null ? r.ip6 : r.ip, dport: port, clamp: res.clamp, mss6: res.mss6, req: reqText, rsp: rspText });
      cid = null;
      if (!ex.ok) {
        // 連線建立了、要求也送出去了，但是伺服器回的大封包一直過不來：curl 就這樣等下去（這裡等 30 秒）
        print('curl: (28) Operation timed out after 30001 milliseconds with 0 bytes received', 'bad');
        print(`  ↳ ${ex.phase === 'data' ? 'TCP 連線有建立起來（SYN、SYN-ACK、ACK 都很小），要求也送出去了，卡住的是伺服器回的、裝滿的資料封包' : 'TCP 連線有建立起來，送出去的要求卻沒有到'}`, 'hint');
        print('  ↳ ' + ex.reason, 'hint');
        app.showTrace(`${dev.name}> curl ${u0}`, ex.log, ex.hops, ex);
        acc.t += 30;
        return done();
      }
    }
    if (rep.fail) {
      // 連上了、要求也送出去了，可是回來的不是 HTTP（或連線被關掉）
      if (verbose) { print(`* ${rep.fail.v}`, 'dim'); print('* Closing connection', 'dim'); }
      print(`curl: (${rep.fail.code}) ${rep.fail.msg}`, 'bad');
      print('  ↳ ' + rep.fail.why, 'hint');
      return done({ remote_ip: remoteIp, remote_port: port });
    }
    // HTTP/2：標頭的名稱一律小寫，連線用的標頭（connection 這些）不能送；HAProxy 自己回的 400 在 HTTP/1.1 會關掉連線，
    // HTTP/2 只是這個串流結束，連線還在（2026-12-23 用真的 curl 8.5.0 連 Wikipedia 量的：left intact）
    if (h2) { rep.proto = 'HTTP/2'; rep.headers = rep.headers.filter(([k]) => !/^(connection|keep-alive|proxy-connection|transfer-encoding|upgrade)$/i.test(k)).map(([k, v]) => [k.toLowerCase(), v]); rep.close = false; }
    // 轉址的 Location 可以是相對的（Grafana 的 /login）：照目前的網址補成完整的
    if (rep.location) rep.location = absLocation(rep.location, U);
    const bytes = rep.body.reduce((a, l) => a + new TextEncoder().encode(l).length + 1, 0), heads = headLines(rep);
    const hops = (res.hops || []).length, rtt = 0.0003 + 0.00025 * hops;
    const t0 = acc.t + (isName ? 0.0021 : 0.00002), tConn = t0 + rtt, tApp = https ? tConn + 2 * rtt + 0.004 : 0, tPre = (tApp || tConn) + 0.00004, tStart = tPre + rtt + 0.0005;
    const tTotal = tStart + (method === 'HEAD' ? 0 : bytes / 11.5e6);
    acc.t = tTotal;
    if (verbose) { heads.forEach((l) => print('< ' + l, 'dim')); }
    const vars = {
      code: rep.code, headers: rep.headers, remote_ip: remoteIp, remote_port: port, local_ip: '', local_port: res.sport || 0, size_download: method === 'HEAD' ? 0 : bytes, size_header: heads.reduce((a, l) => a + l.length + 2, 0),
      size_request: req.reduce((a, l) => a + l.length + 2, 2), content_type: (rep.headers.find(([k]) => k.toLowerCase() === 'content-type') || [])[1] || '', num_headers: rep.headers.length, num_redirects: acc.redirs,
      redirect_url: rep.location || '', time_namelookup: t0, time_connect: tConn, time_appconnect: tApp, time_pretransfer: tPre, time_starttransfer: tStart, time_total: tTotal, speed_download: bytes / Math.max(tTotal, 0.0001), https, httpv: h2 ? '2' : '1.1',
    };
    // -L：跟著 301 / 302 轉過去（前一個回應的內容不印；-I 的話每一個的標頭都印 —— curl -IL 看得到整串轉址）
    if (rep.location && o.follow) {
      if (o.include || method === 'HEAD') heads.forEach((l) => print(l, 'pre'));
      if (acc.redirs >= (+o.maxRedirs >= 0 && o.maxRedirs != null ? +o.maxRedirs : MAX_REDIRS)) { print(`curl: (47) Maximum (${o.maxRedirs != null ? +o.maxRedirs : MAX_REDIRS}) redirects followed`, 'bad'); return done(vars); }
      if (verbose) { if (method !== 'HEAD') print('* Ignoring the response-body', 'dim'); print(connLine(rep, host), 'dim'); print(`* Issue another request to this URL: '${rep.location}'`, 'dim'); }
      acc.redirs++;
      return curlOne(rep.location, o, ctx0, hop + 1, acc);
    }
    if (o.include || method === 'HEAD') heads.forEach((l) => print(l, 'pre'));
    const failed = rep.code >= 400 && (o.fail || o.failBody);
    if (method !== 'HEAD' && (!failed || o.failBody)) {
      // 網頁本身：stdout（終端機或管線），或是存成檔案（-o / -O）
      const name = ctx0.out && ctx0.out !== '-' ? ctx0.out : o.remoteName ? path.replace(/\?.*$/, '').split('/').pop() : null;
      if (name && name !== '/dev/null') {
        const e = xfer.writeText(name, rep.body, false);
        if (e) { print(`Warning: Failed to open the file ${name}: ${e}`, 'bad'); print('curl: (23) Failure writing output to destination', 'bad'); return done(vars); }
        curlLast.wrote = bytes;
      } else if (!name && rep.binary && !piped() && ctx0.out !== '-') {
        print('Warning: Binary output can mess up your terminal. Use "--output -" to tell curl ', 'bad'); print('Warning: to output it to your terminal anyway, or consider "--output <FILE>" to ', 'bad'); print('Warning: save to a file.', 'bad');
        setCode(23); print(`  ↳ 這是一個檔案（${rep.type}），下載成功了：加 -O 存成同名的檔案`, 'hint');
      } else if (!name) rep.body.forEach((l) => print(l, 'pre'));
      if (meterOn && !acc.line) { acc.line = true; curlMeter(bytes, tTotal, o.bar).forEach((l) => print(l, 'pre')); }
    }
    if (failed) print(`curl: (22) The requested URL returned error: ${rep.code}`, 'bad');
    if (verbose) print(connLine(rep, host), 'dim');
    if (x.note) print(x.note, 'hint');
    if (x.kind === 'block') print('  ↳ ' + x.reason, 'hint');
    if (rep.location && !o.follow && !o.silent) print(x.redirect && !https ? `（網站把 HTTP 轉到 HTTPS（${rep.code} → ${rep.location}）：curl 不會自己跟過去，印出來的是轉址那一頁；加 -L 才會跟著轉，-I 看得到 Location）` : `（伺服器回 ${rep.code} ${rep.reason}，要你改去 ${rep.location}：curl 不會自己跟過去；加 -L 才會跟著轉）`, 'hint');
    else if (rep.code >= 400 && !failed && !o.include && method !== 'HEAD' && x.kind !== 'block' && toTty && o.writeOut == null) print(`  ↳ 伺服器回 ${rep.code} ${rep.reason}：curl 照樣把內容（錯誤頁）印出來，結束狀態還是 0；-i 看得到狀態列，-f 讓它變成失敗（22）`, 'hint');
    return done(vars);
  }

  input.addEventListener('keydown', (e) => {
    // less 在跑：每個鍵都是給 less 的（q 離開、空白鍵下一頁、/ 搜尋…；Ctrl+C 因為 LESS 有 K 也是離開）
    const pg = (app.pager || {})[dev.id];
    if (pg && !remote()) {
      if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key) || (e.ctrlKey && e.key.toLowerCase() === 'c' && String(window.getSelection ? window.getSelection() : ''))) return;
      e.preventDefault();
      const r = pagerKey(pg.p, logs, e.key, e.ctrlKey);
      if (r.quit) { delete app.pager[dev.id]; pg.done(r.intr ? 'intr' : 'paged'); }
      draw();
      return;
    }
    // nmap 開著 /dev/tty：字、Enter、Tab、Backspace、Esc 與方向鍵不回顯、不進這一行，排進 tty 的輸入佇列給 nmap 讀；Ctrl+C 還是中斷（Esc 照樣讓外層把焦點移開）
    if ((app.nmapTty || {})[dev.id] && !remote()) {
      const k = ttyKey(e);
      if (k) { e.preventDefault(); ttyQ().push({ ...k, t: st().clock || 0 }); if (e.key !== 'Escape') e.stopPropagation(); return; }
    }
    // ssh 還在本機問問題（要不要相信主機金鑰、密碼、金鑰的通關密語）：Ctrl+C 是送給本機 ssh 的 SIGINT，它直接結束 ——
    // 還沒登入，什麼都沒送到對方；接在管線裡的話整條管線一起結束（後面的 wc 也不會印 0）
    const r0 = remote();
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c' && r0 && r0.conn.proto === 'ssh' && !r0.sess && ['key', 'pass', 'phrase'].includes(r0.stage)) {
      e.preventDefault();
      // 問 yes/no 的時候字會顯示（打到一半的也在），終端機印出 ^C；問密碼的時候不顯示，只換一行
      if (r0.stage === 'key') print(`${xfer.keys.hostPrompt(r0.ks)} ${input.value}^C`, 'cmd');
      input.value = '';
      if (pipeOf(app, dev.id)) pipeAbort(app, dev.id, true);
      remoteClose(st(), r0.conn);
      endRemote();
      draw();
      return;
    }
    // Ctrl+C：停掉正在跑的指令（ping 印出統計；卡住的連線不再等）；沒有東西在跑就和 bash 一樣丟掉這一行。選了一段字的時候留給瀏覽器複製
    if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'c' && !remote()) {
      const picked = String(window.getSelection ? window.getSelection() : '') || input.selectionStart !== input.selectionEnd;
      if (jobOf(app, dev.id)) { e.preventDefault(); jobStop(app, dev.id); draw(); return; }
      if (loopOn() && !picked) { e.preventDefault(); (app.loopIntr ||= {})[dev.id] = app.loopRun[dev.id]; print('^C'); draw(); return; }
      // scp / sftp 在問密碼：中斷連線；sftp> / tftp>：丟掉這一行
      if (xfer.active() && !picked) { e.preventDefault(); xfer.ctrlC(input.value); input.value = ''; draw(); return; }
      if (!picked) { e.preventDefault(); print(`${PS()} ${input.value}^C`, 'cmd'); input.value = ''; draw(); return; }
    }
    if (escLine(e, input)) return;
    const r = remote();
    if (e.key === 'Enter') {
      const secret = (r && (r.stage === 'pass' || r.stage === 'phrase' || !!(r.sess && r.sess.pending && r.sess.pending.secret))) || (!r && xfer.secret());
      const line = secret ? input.value : input.value.trim();
      input.value = '';
      // 密碼可以是空的；reload 的 [confirm] 也可以直接按 Enter
      if (!line && !(secret || (r && (r.stage === 'key' || (r.sess && r.sess.pending))) || (!r && xfer.blankOk()))) return; // ftp 問帳號的時候也可以直接按 Enter
      if (!secret && line) { hist.push(line); hi = hist.length; } // 密碼不留在歷史紀錄裡
      run(line);
    } else if (e.key === 'Tab' && r && r.stage === 'shell') {
      e.preventDefault();
      const c = r.kind === 'ios' ? r.sess.complete(input.value, IOS_CMDS) : r.sess.complete(input.value);
      if (c.line) input.value = c.line;
      if (c.options.length > 1) { print(r.sess.prompt() + ' ' + input.value, 'cmd'); print('  ' + c.options.join('   '), 'dim'); draw(); }
    } else if (e.key === 'ArrowUp') {
      if (hi > 0) { hi--; input.value = hist[hi]; }
      e.preventDefault();
    } else if (e.key === 'ArrowDown') {
      hi = Math.min(hist.length, hi + 1);
      input.value = hist[hi] || '';
      e.preventDefault();
    }
    ownKeys(e);
  });
  // nmap 開著 /dev/tty：沒有 keydown 的輸入（螢幕鍵盤、自動輸入的工具）一樣排進 tty 的輸入佇列、不進這一行（有 keydown 的已經在上面攔下來了）
  input.addEventListener('beforeinput', (e) => {
    if (!(app.nmapTty || {})[dev.id] || remote()) return;
    if (e.inputType === 'insertText' && e.data) { e.preventDefault(); ttyQ().push(...pasteKeys(e.data, st().clock || 0)); }
    else if (e.inputType === 'deleteContentBackward') { e.preventDefault(); ttyQ().push({ key: 'Backspace', c: 127, t: st().clock || 0 }); }
  });
  // 一次貼上好幾行（例如 SSH 進設備之後貼整份設定）：一行一行送出
  input.addEventListener('paste', async (e) => {
    const t = (e.clipboardData && e.clipboardData.getData('text')) || '';
    if ((app.pager || {})[dev.id]) { e.preventDefault(); return; }
    // nmap 開著 /dev/tty：貼上的字一樣排進 tty 的輸入佇列（換行是 Enter）
    if ((app.nmapTty || {})[dev.id] && !remote()) {
      e.preventDefault();
      ttyQ().push(...pasteKeys(t, st().clock || 0));
      return;
    }
    if (!/\n/.test(t) || (remote() && (remote().stage === 'pass' || remote().stage === 'phrase')) || xfer.secret()) return;
    e.preventDefault();
    const lines = t.replace(/\r/g, '').split('\n');
    const last = lines.pop();
    lines[0] = input.value + lines[0];
    input.value = '';
    for (const l of lines) { if (!l.trim()) continue; hist.push(l.trim()); await run(l.trim()); }
    hi = hist.length;
    input.value = last;
  });
  const promptEl = h('span', { class: 'prompt', text: PS() });
  const term = h('div', { class: 'term', onclick: () => input.focus() }, out, h('div', { class: 'term-line' }, promptEl, input));
  // 提示字元跟著目前的狀態變：本機、等待輸入密碼，或已經登入對方的命令列
  drawPrompt = () => {
    const r = remote();
    const sec = !!(r && r.sess && r.sess.pending && r.sess.pending.secret);
    const paging = !r && !!(app.pager || {})[dev.id]; // less 在跑
    const busy = !r && (!!jobOf(app, dev.id) || loopOn() || paging); // 指令（或迴圈）還在跑：沒有提示字元
    const x = r ? null : xfer.active(); // scp / sftp / tftp 在等輸入
    promptEl.textContent = busy ? '' : x ? xfer.prompt() : !r ? ((app.tfAsk || {})[dev.id] ? '  Enter a value:' : (app.ufwAsk || {})[dev.id] ? app.ufwAsk[dev.id].prompt.trimEnd() : PS()) : r.stage === 'key' ? xfer.keys.hostPrompt(r.ks) : r.stage === 'phrase' ? r.ks.ask : r.stage === 'user' ? 'Username:' : r.stage === 'pass' || sec ? 'Password:' : r.sess ? r.sess.prompt() : ''; // 還在驗證（試金鑰）的時候沒有提示字元
    // 自己的 shell 的提示字元照 Ubuntu 的 PS1 上色
    if (!busy && !x && !r && promptEl.textContent === PS()) { const ps = promptSpans(PS() + ' '); if (ps) promptEl.replaceChildren(...spansOf(ps)); }
    input.type =(r && (r.stage === 'pass' || r.stage === 'phrase' || sec)) || (x && xfer.secret()) ? 'password' : 'text';
    input.placeholder = paging ? 'less：空白鍵 / b 翻頁、j / k 一行、/ 搜尋、q 離開' : busy && !r && (app.nmapTty || {})[dev.id] ? 'nmap 讀鍵（不顯示）：v / V 詳細、d / D 除錯、p / P 封包追蹤、? 說明、其他鍵看進度；Ctrl+C 停止'
      : busy ? 'Ctrl+C 停止' : r || x ? '' : 'ping 192.168.1.1';
  };
  // 沒有在打字的時候，設備那一端也可能因為閒置太久而把連線切掉
  app.refreshers.push(() => {
    if (logs.length !== shown) draw(); // 還在跑的 ping 又印了幾行、卡住的連線有了結果（ui/jobs.js）
    const r = remote();
    if (!r || r.stage !== 'shell') return;
    const a = remoteAlive(st(), r.conn);
    if (!a.ok) { lost(r, a); draw(); return; }
    if ((r.kind !== 'ios' || r.monitor) && consoleFollow(app, r.conn.to, 'vty:' + r.conn.cid, print)) draw();
  });
  const chips = dev.docker ? ['docker ps -a', 'docker port web', 'curl http://localhost:8080', 'ip addr', 'help'] : dev.tf ? ['ls', 'cat main.tf', 'terraform init', 'terraform plan', 'terraform apply', 'help'] : dev.git ? ['git log --oneline', 'git show HEAD', './backup.sh', 'git status', 'git diff', 'help']
    : dev.py ? ['ls', `cat ${dev.py.main}`, `python3 ${dev.py.main}`, 'pip list', 'help']
    : dev.ansible ? ['ls', 'cat inventory.ini', `ansible-playbook -i inventory.ini ${dev.ansible.file}`, `ansible-playbook -i inventory.ini ${dev.ansible.file} --check -v`, 'help']
      : ['ip addr', 'ip route', 'ping 8.8.8.8', 'traceroute 8.8.8.8', 'nslookup www.example.com', 'ip neigh', 'help'];
  body.append(term, h('div', { class: 'chips' }, chips.map((x) =>
    h('button', { class: 'chip btnchip', type: 'button', title: x, onclick: () => { hist.push(x); hi = hist.length; run(x); } }, // 很長的指令會換行：一個參數一個參數換（--check 不會從中間斷開）
      h('span', { class: 'ell' }, x.split(' ').flatMap((w, i) => [i ? ' ' : null, h('span', { class: 'tok', text: w })]))))));
  draw();
  setTimeout(() => input.focus(), 30);
}
 