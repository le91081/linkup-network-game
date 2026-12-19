// nmap 7.94SVN（Ubuntu 24.04 的 nmap 7.94+git20230807.3be01efb1+dfsg-3build2）的 nmap-service-probes —— 工具產生的，不要手改。
// 原檔是 Nmap Public Source License（https://nmap.org/npsl/）。探測全部都在：名稱、送出去的位元組（q）、rarity、ports、sslports、
// totalwaitms（wait）、tcpwrappedms（wrap）、fallback，以及每個探測所有 match 認得的服務（services，soft match 之後決定下一個探測用）；
// match / softmatch 原本 11917 條，這裡只留遊戲裡的伺服器真的會比對到的 45 條，加上會撞到 match limit 的 2 條
// （line 是原檔的行號；re 是原檔 m|…| 中間的字，用 engine/pcre.js 比對）
const R = (s) => s.split(',').filter(Boolean).map((x) => { const [a, b] = x.split('-').map(Number); return [a, b == null ? a : b]; });
const P = (proto, name, q, o, services, matches) => ({ proto, name, q, rarity: o.r ?? 5, ports: R(o.ports || ''), sslports: R(o.ssl || ''), wait: o.w ?? 5000, wrap: o.wrap ?? 2000, fallback: o.fb || null, noPayload: !!o.np, services: services.split(' ').filter(Boolean), matches });
const M = (svc, re, flags, line, o = {}) => ({ svc, re, flags, line, soft: !!o.s, cpe: o.cpe || [], p: o.p, v: o.v, i: o.i, h: o.h, o: o.o, d: o.d });
export const NSP = { exclude: 'T:9100-9107', probes: [
  P('TCP', 'NULL', '', { w: 6000, wrap: 3000 }, '1c-server 3cx-tunnel 4d-server aastra-pbx acap acarsd acmp apachemq activesync adabas-d adobe-crossdomain afsmain airserv-ng altiris-agent amanda AndroMouse antivir anyremote aperio-aaf aplus app appguard-db argus arkeia arkstats articy-server artsd asterisk asterisk-proxy asus-nfc asus-transfer audit autosys avg afbackup backdoor bandwidth-test barracuda-dcagent barracuda-bcp bas basestation beidpcscd bf2rcon bgp bitcoin bitcoin-jsonrpc bittorrent softwarepatrol scmbug bro bru bruker-axs buildservice burk-autopilot bzfs ca-mq ca-unicenter caicci ccirmtd calibre-json castv2 cccam nnsrv cddbp ceph chargen chat chat-ctrl check_mk chess chilliworx cirrato-client citadel citrix-ica citrix-ima citynet clementine clsbd cmrcservice codeforge concertosendlog concertotimesync conference complex-link commvault compuware-lm cops control-m crestron-control crestron-ctp crestron-xsig crossfire cyrus-sync cvspserver cvsup damewaremr darkcomet daytime devonthink diablo2 dict digital-sprite-status digifort digifort-analytics digifort-lpr directconnect directconnect-admin directupdate diskmonitor lmtp docker-swarm doka5 drawpile durian dvr-video d-mp dnsix drac-console dragon drobo-nasd drobo-dsvc drweb dynast-solver echolink enemyterritory efi-webtools efi-workstation eftserv ericom eggdrop egosecure-xmlrpc electra emc-datadomain enistic-manager envisalink epoptes-client epp eve-online exacqvision exec fcpv2 fhem fiesta-online filemaker-xdbc filenet-pch filezilla finger firewall fortinet-sso fsd freevcs frozen-bubble file-replication freedoko ftp ftp-proxy valentinadb varnish-cli vdr freeswitch-event fsae fw1-rlogin fyre g15daemon galaxy gamebots gamebots-control g-data-sec gcs-clientgw geovision-mobile gnats ganglia genetec-5400 genetec-5500 git-daemon teamtalk telematics telnet goldsync gms gnatbox gnupg gkrellm gopher g6-remote giop guildwars2-heartbeat H.323-gatekeeper hama-radio hama-radio2 hddtemp helpdesklog honeywell-ripsd hptsvr hpiod http http-proxy hp-gsg hylafax ibm-hmc ichat ice ident igel-remote ilo ilo-console ipmi-usb imap ssl/imap imap-proxy imsp inetd infopark instrument-manager intelatrac pycharm jetbrains-lock intermapper intertel-ctl intranetchat ipcam ipmi-advertiserd ipremote ipfs ipsi ir-alerts irc irc-proxy inspircd-spanning-tree irods iscp iscsi issc iss-realsecure isymphony-cli isymphony-client ixia-unknown java-cim java-message-service code42-messaging java-object jboss-remoting jdbc jdwp jenkins-listener jetdirect jmond jtag junoscript keepnote kguard klogin kismet kismet-drone ksystemguard landesk ldap ldminfod libp2p-multistream lineage-ii lisa litecoin-jsonrpc logevent lns lsx lucent-fwadm mailq maya mcms-command mediad meetingmaker melange metasploit midas millennium minecraft minecraft-socketapi minecraft-votifier misys-loaniq modem monop moo monetdb monetdb-ctl mpd mpich2 mserv mudnames munin multiplicity mu-connect mu-game mupdate mwti-rpc napster ncat-chat netop netrek netusb nping-echo nrpep ndmp nmea-0183 nngs nutcracker nuuo-vnc omniback outpost-ctl para-ups pcmiler pc-monitor pcmeasure pso-login pso-gate precomd printer-json donkey lanforge login loginserver logpad maas-rpc maplestory mtap mentorbs meterpreter millennium-ils monopd mud musicvr myproxy mysql minisql ms-wbt-server nagios-nsca nbd ncacn_http ncd-diag ncid netbackup-bpdbm netdevil netsaint netsoul netstat netsupport-dna netsync netbios-ssn netbus nntp nntp-proxy novastor-backup nsunicast netsupport nvidia-update oftp oo-defrag openflow openfpc openlookup openttd openwebnet ovhcheckout palace paloalto-agent parallels-server papouch-tme partimage patrol pcanywheredata perfd pbmasterd pblocald p4d pgas pharos pi-hole-stats pjlink poweroff prelude-manager polycom-mgc pyro python-mp pksd pioneers pioneers-meta pop2 pop3 pop3-proxy pop3pw portlistener pot pptp pmud printer printer-admin prisontale pfservice pvx pwdgen qaweb qconn qemu-vlan qsp-proxy qnap-rtrr qotd quagga quest_launcher qtopia-transfer r1soft-cdp radmind rationalsoft razor2 remoting rcon rds renderer remote-rac rethinkdb-intracluster rgpsp rconj realplayfavs resvc remoteanything reverse-ssl rexec rfbuoy rhapsody rifa-dvr riegl-license righteous-backup rmate rmmd roku roku-remote rowmote rsa-appliance rsync rtrdb rpacd rpd runes-of-magic saft samsung-sap sap-logviewer saprouter scalix-ual scanager serial servicetags siemens-xtrace sieve silkroad-online sftp sgms sguil shaiya sharefolder shell bindshell satstrat securepath service-monitor slnp slx sma-solar stageremote starutil smtp-proxy smtp fw1-topology fw1-pslogon smtp-stats snapmirror snpp sobby socks-proxy sonork sophos sourceviewerserver urp sourceoffice sphinx-search spideroak splashtop spmd ssh soldat solproxy stockfish stratum sun-alom synchroedit sysinfo textui teamviewer topdesk beep synergy kvm RemoteMouse systat taxinav tcpwrapped tdm teamspeak-tcpquery telnet-proxy tn3270 terraria thinprint tinc time timeedit tinyfw tivo-remote tmail togamelogin trackerlink traficon-flux transferimg trasker trendnet-webcam keriopfservice keriopfgui trackmania-gbx ums-webviewer unknown upnp urbackup usher venti vidyoroom virtualhere visitview vmware-auth ssl/vmware-auth vmware-aam vnc vport vspe vtun vhcs warcraft watchguard weather websense-eim websm weprint wifi-mouse wikidpad wincor-atm winshell workrave xbmsp xinetd xfce-session xmail-ctrl xmbmon xine-remote yiff zebra zenworks pcp sharp-twain bprd omapi openvpn openvpn-management osiris rtsp svnserve sumatra-ds trinitycore ttscp icecream afs3-fileserver unitrends-backup vss vtp wingate-control wingate mail-admin ppp pppctl qds honeypot dlswpn tunnelvision domain amx-icsp uc4 wbem wcbackup wolfssl wyse-devmgr xml-print zenius-sms zeo zeo-monitor zos-commserver zmtp minebuilder quasar landesk-rc kerberos-sec ms-pe-exe elf-exe', [
    M('ftp', '^220 Service ready for new user\\.\\r\\n', '', 720, { p: 'oftpd', o: 'Unix' }),
    M('ftp', '^220 \\(vsFTPd ([-.\\w]+)\\)\\r\\n$', '', 789, { p: 'vsftpd', v: '$1', o: 'Unix', cpe: ['cpe:/a:vsftpd:vsftpd:$1'] }),
    M('mysql', '^.\\0\\0\\0\\x0a(8\\.[-_~.+\\w]+)\\0...\\0', 's', 2232, { p: 'MySQL', v: '$1', cpe: ['cpe:/a:mysql:mysql:$1'] }),
    M('nagios-nsca', '^.{128}[\\x52-\\x7F]...$', 's', 2250, { p: 'Nagios NSCA' }),
    M('rsync', '^@RSYNCD: (\\d+)', '', 2919, { i: 'protocol version $1' }),
    M('smtp', '^220([\\s-]\\S+) ESMTP Postfix', '', 3137, { p: 'Postfix smtpd', h: '$1', cpe: ['cpe:/a:postfix:postfix'] }),
    M('ssh', '^SSH-([\\d.]+)-OpenSSH_([\\w._-]+)[ -]{1,2}Ubuntu[ -_]([^\\r\\n]+)\\r?\\n', '', 3524, { p: 'OpenSSH', v: '$2 Ubuntu $3', i: 'Ubuntu Linux; protocol $1', o: 'Linux', cpe: ['cpe:/a:openbsd:openssh:$2', 'cpe:/o:canonical:ubuntu_linux', 'cpe:/o:linux:linux_kernel'] }),
    M('ssh', '^SSH-(\\d[\\d.]+)-Cisco-(\\d[\\d.]+)\\r?\\n$', '', 3589, { p: 'Cisco SSH', v: '$2', i: 'protocol $1', o: 'IOS', cpe: ['cpe:/a:cisco:ssh:$2', 'cpe:/o:cisco:ios'] }),
    M('ssh', '^SSH-([\\d.]+)-ROSSSH\\r\\n', '', 3681, { p: 'MikroTik RouterOS sshd', i: 'protocol $1', o: 'Linux', d: 'router', cpe: ['cpe:/o:linux:linux_kernel', 'cpe:/o:mikrotik:routeros'] }),
    M('ssh', '^SSH-([\\d.]+)-(?=[\\w._-]{5,15}\\r?\\n$).*(?:[a-z](?:[A-Z]\\d|\\d[A-Z])|[A-Z](?:[a-z]\\d|\\d[a-z])|\\d(?:[a-z][A-Z]|[A-Z][a-z]))', '', 3766, { p: 'FortiSSH', i: 'protocol $1', cpe: ['cpe:/o:fortinet:fortios'] }),
    M('ssh', '^SSH-([\\d.]+)-(?=[\\w._-]{5,15}\\r?\\n$)(?!.*[sS][sS][hH]).*[b-df-hj-np-tv-xzB-DF-HJ-NP-TV-XZ]{5}', '', 3768, { p: 'FortiSSH', i: 'protocol $1', cpe: ['cpe:/o:fortinet:fortios'] }),
    M('ssh', '^SSH-([\\d.]+)-', '', 3770, { s: 1, i: 'protocol $1' }),
    M('telnet', '^\\xff\\xfb\\x01\\xff\\xfb\\x03\\xff\\xfd\\x18\\xff\\xfd\\x1f$', '', 3833, { p: 'Cisco router telnetd', o: 'IOS', d: 'router', cpe: ['cpe:/a:cisco:telnet', 'cpe:/o:cisco:ios'] }),
    M('telnet', '^(?:\\xff(?:[\\xfb-\\xfe].|\\xf0|\\xfa..))+(?:[\\0-\\x7f]|$)', '', 5279, { s: 1 }),
  ]),
  P('TCP', 'GenericLines', '\r\n\r\n', { r: 1, ports: '21,23,35,43,79,98,110,113,119,199,214,264,449,505,510,540,587,616,628,666,731,771,782,1000,1010,1040-1043,1080,1212,1220,1248,1302,1400,1432,1467,1501,1505,1666,1687-1688,2010,2024,2600,3000,3005,3128,3310,3333,3940,4155,5000,5400,5432,5555,5570,6112,6432,6667-6670,7144,7145,7200,7780,8000,8138,9000-9003,9801,11371,11965,13720,15000-15002,18086,19150,26214,26470,31416,30444,34012,56667', ssl: '989,990,992,995', wrap: 3000 }, '3m-sip abc achat adobe-crossdomain airdroid spectraport antivir as-servermap access-remote-pc as-sts authpoint avaya-aom avk backdoor banner-ivu biff bigant bitdefender-ctrl bittorrent-tracker bnetd boinc bru bzr caldav cassandra-native cisco-lm ciscopsdm cisco7200sim citrix-licensing clickhouse computone-intelliserver crossmatchverifier clam cmae conserver crestron-control cso csync daap datamaxdb desktop-central digi-usb dps-shell drb hpdss dusk ecopy elm-agent elm-manager eggdrop emc-pp-mgmtsvc etrayz-setup extron-serial finger ftp medcart modbus mon mysql ndv netbackup nimp nsi ftp-proxy flashconnect gearman genetec-directory geovision-control geovision-audio gipc gkrellm gntp gopher gopro-json go-login control-gc-ports h2-pg halfd haproxy-stats hasp-lm hpssd http http-proxy hp-problemdiagnostics icontrolav2 ident imap imond inetd intow insteon-plm asf-rmcp ircbot irc irc-proxy irr istat isymphony-status itach jd-gui jrpgt jtag kerberos-sec keyence-pc labtech-redirector laserfiche lastfm lexlm linuxconf lirc loglogic memcached minecraft multicraft netapp-filer netasq-admin netbios-ssn netsaint nsclient olsrd-txtinfo omniback omniinet opentable-listener opentable oracle-db-rmi paromed pathfinder-xml pbs-maui pbs pmcd icy pgbouncer ph-addressbook pop3 pop3-proxy postgresql printer printeron priv-print qmqp qnap-transcode rethinkdb-client realport redcarpet rlm rsa-authmgr rtsp s2-emerge samsung-twain saprouter sdcomm scmm seagull-lm bindshell textui sharp-remote smtp solfe softros-im spamassassin sqlmonitor starbound stargazer sstp smux sphereicall t-doc-2000 talesofpirates-gate telemecanique telnet tor-control univention-json uucp upnp ups whois wincomm zebedee bmc-perform-service nntp transbase tsd tsdns uptime-agent unreal-media signiant spy-net vizio-tv vnc bitkeeper webcache zenimaging ajp12 nuttcp upsd websense-eim websocket wesnoth workrave wrproxy wtam wub-command xboxdebug xns zabbix zmodem', [
  ]),
  P('TCP', 'GetRequest', 'GET / HTTP/1.0\r\n\r\n', { r: 1, ports: '1,70,79,80-85,88,113,139,143,280,497,505,514,515,540,554,591,620,631,783,888,898,900,901,1026,1080,1042,1214,1220,1234,1314,1344,1503,1610,1611,1830,1900,2001,2002,2030,2064,2160,2306,2396,2525,2715,2869,3000,3002,3052,3128,3280,3372,3531,3689,3872,4000,4444,4567,4660,4711,5000,5427,5060,5222,5269,5280,5432,5800-5803,5900,5985,6103,6346,6544,6600,6699,6969,7002,7007,7070,7100,7402,7776,8000-8010,8080-8085,8088,8118,8181,8530,8880-8888,9000,9001,9030,9050,9080,9090,9999,10000,10001,10005,11371,13013,13666,13722,14534,15000,17988,18264,31337,40193,50000,55555', ssl: '443,993,995,1311,1443,3443,4443,5061,5986,7443,8443,8531,9443,10443,14443,44443,60443', wrap: 3000 }, 'adobe-crossdomain ajp13 athinfod automate am-pdp amqp as2 keriopfservice backupexec-remote backdoor banner-ivu beep bentley-projectwise bigant bittorrent bitcoin-jsonrpc bluecoat-logd brio caldav cassandra-native clickhouse cryptonote csta daap dnet-keyproxy docker drda dslcpe econtagt elasticsearch emco-remote-screenshot encase eth-jsonrpc fhem finger git gnutella gopher gopher-proxy goverlan gpsd gpsd-ng groupwise hadoop-ipc hillstone-vpn hp-logic-analyzer http-proxy ovs-agent http ipp ntop-http ssl/http ssl http-ocsp hnap hue-link foolscap icontrolav2 imap-proxy magent mapreduce mas-financial mep mtap minecraft mobilemouse modbus mongodb motorola-devmgr mrtgext-nlm msn ibank2 icap ident imap ssl/imap intermec-bri irc ingrian-xml jabber james-admin jicp olsrd-jsoninfo jxta kazaa-http kazaa-peerpoint kdb kerberos-sec lcdproc listserv loadrunner-vts lscp megafillers mogilefs moneyworks mosmig napster bittorrent-tracker ndb_mgmd net-rpc netbios-ssn netwareip nimbud-netmon ntrip giop obiee oem-agent openerp opinionsquare optommp oracle-mts oracle-nm oracle-vs ormi pcs-partner ssl/pop3 postgresql pgpool postgrey powerchute niprint ratnj raop redis retrospect relp rfidquery rotctld rtsp sassafras seti-proxy shell icy shoutcast shoutirc sip slimp3 soap smtp spamassassin speech sphinx-search sopcast syncplay-json tcpmux telnet textui tor-socks tor-info uptime-agent utsessiond utsvc upnp uucp netbackup ndmp valentinadb vnc-http vzagent ripbot xml-rpc aspi sunscreen-adm honeypot ilo-vm iota-api remoting wbem webdav websocket whois winagents-hyperconf winbox wsman ws-discovery xmpp printer zftp-admin mmouse msdtc', [
    M('http', '^HTTP/1\\.[01] \\d\\d\\d.*\\r\\nServer: nginx/([\\d.]+)\\r\\n', 's', 6948, { p: 'nginx', v: '$1', cpe: ['cpe:/a:igor_sysoev:nginx:$1'] }),
    M('http', '^HTTP/1\\.[01] \\d\\d\\d.*\\r\\nServer: nginx/([\\d.]+) \\(Ubuntu\\)\\r\\n', 's', 6949, { p: 'nginx', v: '$1', i: 'Ubuntu', o: 'Linux', cpe: ['cpe:/a:igor_sysoev:nginx:$1', 'cpe:/o:canonical:ubuntu_linux', 'cpe:/o:linux:linux_kernel'] }),
    M('http', '^HTTP/1\\.[01] \\d\\d\\d .*\\r\\nDate: .*\\r\\nServer: cisco-IOS\\r\\n', '', 7045, { p: 'Cisco IOS http config', o: 'IOS', cpe: ['cpe:/o:cisco:ios'] }),
    M('http', '^HTTP/1\\.0 200 OK\\r\\n(?:[^\\r\\n]+\\r\\n)*?Content-Type: text/html.*\\r\\n\\r\\n<!DOCTYPE html PUBLIC.*<title>RouterOS router configuration page</title>', 's', 7153, { p: 'MikroTik router config httpd', o: 'RouterOS', d: 'router', cpe: ['cpe:/o:mikrotik:routeros'] }),
    M('http', '^HTTP/1\\.[01] \\d\\d\\d .*\\r\\nDate: .*\\r\\nServer: xxxxxxxx-xxxxx\\r\\n', '', 10213, { p: 'Fortinet security device httpd', d: 'security-misc' }),
    M('http', '^HTTP/1\\.1 200 \\r\\nAccept-Ranges: bytes\\r\\nETag: W/"[^"]+"\\r\\nLast-Modified: .*\\r\\nContent-Type: text/html\\r\\nContent-Length: \\d+\\r\\nDate: .*\\r\\nConnection: close\\r\\n\\r\\n<\\?xml version="1\\.0" encoding="ISO-8859-1"\\?>\\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1\\.0 Strict//EN"\\n   "http://www\\.w3\\.org/TR/xhtml1/DTD/xhtml1-strict\\.dtd">\\n<html xmlns="http://www\\.w3\\.org/1999/xhtml" xml:lang="en" lang="en">\\n<head>\\n    <title>Apache Tomcat</title>', '', 10250, { p: 'Apache Tomcat', cpe: ['cpe:/a:apache:tomcat'] }),
    M('ipp', '^HTTP/1\\.0 \\d\\d\\d (?:[^\\r\\n]*\\r\\n(?!\\r\\n))*?Server: CUPS/([-\\w_.]+)', 's', 11162, { p: 'CUPS', v: '$1', cpe: ['cpe:/a:apple:cups:$1'] }),
    M('rtsp', '^RTSP/1.0 .*\\r\\n', '', 11854, { s: 1 }),
  ]),
  P('TCP', 'HTTPOptions', 'OPTIONS / HTTP/1.0\r\n\r\n', { r: 4, ports: '80-85,2301,631,641,3128,5232,6000,8080,8888,9999,10000,10031,37435,49400', ssl: '443,4443,8443', wrap: 3000, fb: 'GetRequest' }, 'apollo-server caldav dgld docker ets2 irc ipp http kmldonkey http-proxy kerberos-sec monsoon msdtc policy pop3 rtsp sand-db stingray tgcmd upnp vnc-http webdav websocket', [
  ]),
  P('TCP', 'RTSPRequest', 'OPTIONS / RTSP/1.0\r\n\r\n', { ports: '80,554,3052,3372,5000,7070,8080,10000', ssl: '322', wrap: 3000, fb: 'GetRequest' }, 'raop rtsp http http-proxy remote-control rtsp-proxy sonicmq powerchute msdtc upnp', [
  ]),
  P('TCP', 'RPCCheck', '\x80\x00\x00(r\xfe\x1d\x13\x00\x00\x00\x00\x00\x00\x00\x02\x00\x01\x86\xa0\x00\x01\x97|\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 4, ports: '81,111,199,514,544,710,711,1433,2049,4045,4999,7000,8307,8333,17007,32750-32810,38978', wrap: 3000 }, 'unicorn-ils afp consul airmedia-audio exportfs goldengate honeywell-confd http jabber kdb kerberos kapow-robot kvm lanrev-agent mxie sybase-adaptive sybase-backup syncsort-cmagent synobtrfsreplicad tandem-print drda ms-sql-s netman nim ossec-agent riverbed-stats rpcbind rtdscchcch raid-mon solidworks-remotesolve telnet tina smux shell kshell securetransport ed2klink sarad upnp virtualgl ssl', [
    M('rpcbind', '^\\x80\\0\\0.\\x72\\xfe\\x1d\\x13\\0\\0\\0\\x01\\0\\0\\0\\0\\0\\0\\0[\\x00-\\x03\\x06]', '', 12287),
  ]),
  P('UDP', 'RPCCheck', 'r\xfe\x1d\x13\x00\x00\x00\x00\x00\x00\x00\x02\x00\x01\x86\xa0\x00\x01\x97|\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 1, ports: '17,88,111,407,500,517,518,1419,2427,4045,10000,10080,12203,27960,32750-32810,38978', wrap: 3000 }, 'amanda bittorrent-udp-tracker bittorrent-utp brio dnastar slp-srvreg radius rpcbind kerberos-sec talk chargen isakmp jetadmin lantronix-config mp-automation nameserver ppp qotd mohaa mohaa-gamespy ericssontimestep rtp sauerbraten sentinel-lm ssdp timbuktu utorrent-udp webmin quake3 apple-sasl nat-pmp xdmcp dtls', [
    M('rpcbind', '^\\x72\\xFE\\x1D\\x13\\0\\0\\0\\x01\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\x02', '', 12366),
  ]),
  P('UDP', 'DNSVersionBindReq', '\x00\x06\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07version\x04bind\x00\x00\x10\x00\x03', { r: 1, ports: '53,1967,2967,26198', wrap: 3000 }, 'domain dcc isakmp kerberos-sec symantec-av tunnel-test unreal cisco-sla-responder statd dtls chargen', [
    M('domain', '\\x07version\\x04bind\\0\\0\\x10\\0\\x03\\xc0\\x0c\\0\\x10\\0\\x03.{7}(\\d[-\\w.+]*?)-[Uu]buntu', 's', 12463, { p: 'ISC BIND', v: '$1', i: 'Ubuntu Linux', o: 'Linux', cpe: ['cpe:/a:isc:bind:$1', 'cpe:/o:linux:linux_kernel'] }),
    M('domain', '\\x07version\\x04bind\\0\\0\\x10\\0\\x03\\xc0\\x0c\\0\\x10\\0\\x03.{7}dnsmasq-([-\\w. +]+)$', 's', 12485, { p: 'dnsmasq', v: '$1', cpe: ['cpe:/a:thekelleys:dnsmasq:$1'] }),
    M('domain', '^(?:..)?\\0\\x06\\x81\\x85\\0\\x01\\0\\0\\0\\0\\0\\0\\x07version\\x04bind\\0\\0\\x10\\0\\x03', '', 12566, { p: 'Unbound', cpe: ['cpe:/a:nlnetlabs:unbound'] }),
    M('domain', '^(?:..)?\\0\\x06\\x81\\x84\\0\\x01\\0\\0\\0\\0\\0\\0\\x07version\\x04bind\\0\\0\\x10\\0\\x03', '', 12568, { p: 'Cloudflare public DNS' }),
  ]),
  P('TCP', 'DNSVersionBindReqTCP', '\x00\x1e\x00\x06\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00\x07version\x04bind\x00\x00\x10\x00\x03', { r: 3, ports: '53,135,512-514,543,544,628,1029,13783,2068,2105,2967,5000,5323,5520,5530,5555,5556,6543,7000,7008', ssl: '853', wrap: 3000, fb: 'DNSVersionBindReq' }, 'ccnet clementine-remote exec domaintime goldengate http iscsi ixia login klogin kshell ssc-agent apcupsd kvm minecraft modbus pafserver utrmcd vnetd progress sdlog freeciv imaze-game msrpc mc-nmf ormi arkeia qcheck qmqp sip sybase-adaptive telecom-misc warcraft upnp xtunnels ssl', [
  ]),
  P('UDP', 'DNSStatusRequest', '\x00\x00\x10\x00\x00\x00\x00\x00\x00\x00\x00\x00', { ports: '53,69,135,1761,26198', wrap: 3000 }, 'domain iodine msrpc netprobe tftp landesk-rc', [
  ]),
  P('TCP', 'DNSStatusRequestTCP', '\x00\x0c\x00\x00\x10\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 7, ports: '53,513,514,6050,41523', ssl: '853', wrap: 3000, fb: 'DNSStatusRequest' }, 'arcserve login minecraft shell wow', [
  ]),
  P('UDP', 'NBTStat', '\x80\xf0\x00\x10\x00\x01\x00\x00\x00\x00\x00\x00 CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\x00\x00!\x00\x01', { r: 4, ports: '137', wrap: 3000 }, 'domain netbios-ns ntp osu-nms', [
    M('netbios-ns', '^\\x80\\xf0\\x84\\0\\0\\0\\0\\x01\\0\\0\\0\\0 CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\\0\\0!\\0\\x01\\0\\0\\0\\0...([\\w\\-]{1,15})[\\s]{0,14}\\0\\x04\\0.*?([\\w\\-]{1,15})[\\s]{0,14}\\x1e\\x84\\0\\0\\0\\0\\0\\0\\0', 's', 12896, { p: 'Samba nmbd netbios-ns', i: 'workgroup: $2', h: '$1', cpe: ['cpe:/a:samba:samba'] }),
  ]),
  P('UDP', 'Help', 'help\r\n\r\n', { r: 3, ports: '7,13,37,42', wrap: 3000 }, 'chargen echo daytime drweb time nameserver valve-steam', [
  ]),
  P('TCP', 'Hello', 'EHLO\r\n', { r: 8, ports: '25,587,3025', ssl: '465', w: 7500, wrap: 3000 }, 'exalead smtp smtp-proxy', [
  ]),
  P('TCP', 'Help', 'HELP\r\n', { r: 3, ports: '1,7,21,25,79,113,119,515,587,1111,1311,12345,2401,2627,3000,3493,6560,6666-6670,14690,22490', ssl: '465,990', w: 7500, wrap: 3000 }, 'acpc aleph bitkeeper caldav chat cvspserver echo irc-proxy ftp ftp-proxy finger freenet gd-comm gnuserv http http-proxy ident ipp irc jabber laserfiche lmtp nntp pop3pw printer print-monitor bindshell slurm smtp smtp-proxy speechd tcpmux telnet vulnserver nut webster xmpp-transport', [
  ]),
  P('TCP', 'SSLSessionReq', '\x16\x03\x00\x00S\x01\x00\x00O\x03\x00?G\xd7\xf7\xba,\xee\xea\xb2`~\xf3\x00\xfd\x82{\xb9\xd5\x96\xc8w\x9b\xe6\xc4\xdb<=\xdbo\xef\x10n\x00\x00(\x00\x16\x00\x13\x00\n\x00f\x00\x05\x00\x04\x00e\x00d\x00c\x00b\x00a\x00`\x00\x15\x00\x12\x00\t\x00\x14\x00\x11\x00\x08\x00\x06\x00\x03\x01\x00', { r: 1, ports: '261,271,322,324,443,444,448,465,548,563,585,636,684,853,989,990,992-995,1241,1311,1443,2000,2221,2252,2376,2443,3443,4433,4443,4444,4911,5061,5443,5550,5868,5986,6251,6443,6679,6697,7000,7210,7272,7443,8009,8181,8194,8443,8531,8883,9001,9443,10443,14443,15002,44443,60443', wrap: 3000, fb: 'GetRequest' }, 'echo ssl ssl/sophos ssl/openvas adabas afp ajp13 cpu decomsrv dsr-video ftp h.239 h323q931 http http-proxy ilo-vm iperf3 login maxdb msexchange-logcopier modbus netbios-ssn pbx-alarm pop3-proxy postx-reporting progress ptcp ptp-ip remoting siebel xtel tor storagecraft-image vmware-print xamarin', [
    M('ssl', '^\\x15\\x03[\\x00-\\x03]\\0\\x02\\x02[F\\x28]', '', 13464),
  ]),
  P('TCP', 'TerminalServerCookie', '\x03\x00\x00*%\xe0\x00\x00\x00\x00\x00Cookie: mstshash=nmap\r\n\x01\x00\x08\x00\x03\x00\x00\x00', { r: 7, ports: '3388,3389', wrap: 3000, fb: 'TerminalServer' }, 'ms-wbt-server', [
  ]),
  P('TCP', 'TLSSessionReq', '\x16\x03\x00\x00i\x01\x00\x00e\x03\x03U\x1c\xa7\xe4random1random2random3random4\x00\x00\x0c\x00/\x00\n\x00\x13\x009\x00\x04\x00\xff\x01\x00\x000\x00\r\x00,\x00*\x00\x01\x00\x03\x00\x02\x06\x01\x06\x03\x06\x02\x02\x01\x02\x03\x02\x02\x03\x01\x03\x03\x03\x02\x04\x01\x04\x03\x04\x02\x01\x01\x01\x03\x01\x02\x05\x01\x05\x03\x05\x02', { r: 1, ports: '443,444,465,636,989,990,992,993,994,995,1241,1311,2252,3388,3389,4433,4444,5061,6679,6697,8443,8883,9001', wrap: 3000, fb: 'GetRequest' }, 'ssl autonomic-mrad iperf3', [
    M('ssl', '^\\x16\\x03[\\0-\\x04]..\\x02\\0\\0.\\x03[\\0-\\x03]', 's', 13656),
  ]),
  P('TCP', 'SSLv23SessionReq', '\x80\x9e\x01\x03\x01\x00u\x00\x00\x00 \x00\x00f\x00\x00e\x00\x00d\x00\x00c\x00\x00b\x00\x00:\x00\x009\x00\x008\x00\x005\x00\x004\x00\x003\x00\x002\x00\x00/\x00\x00\x1b\x00\x00\x1a\x00\x00\x19\x00\x00\x18\x00\x00\x17\x00\x00\x16\x00\x00\x15\x00\x00\x14\x00\x00\x13\x00\x00\x12\x00\x00\x11\x00\x00\n\x00\x00\t\x00\x00\x08\x00\x00\x06\x00\x00\x05\x00\x00\x04\x00\x00\x03\x07\x00\xc0\x06\x00@\x04\x00\x80\x03\x00\x80\x02\x00\x80\x01\x00\x80\x00\x00\x02\x00\x00\x01\xe4i<+\xf6\xd6\x9b\xbb\xd3\x81\x9f\xbf\x15\xc1@\xa5o\x14,M \xc4\xc7\xe0\xb6\xb0\xb2\x1f\xf9)\xe8\x98', { r: 8, ports: '443,444,465,548,636,989,990,992,993,994,995,1241,1311,2000,4433,4444,5550,7210,7272,8009,8194,8443,9001', wrap: 3000, fb: 'GetRequest' }, 'ssl iperf3 misys-loaniq', [
  ]),
  P('TCP', 'Kerberos', '\x00\x00\x00qj\x81n0\x81k\xa1\x03\x02\x01\x05\xa2\x03\x02\x01\n\xa4\x81^0\\\xa0\x07\x03\x05\x00P\x80\x00\x10\xa2\x04\x1b\x02NM\xa3\x170\x15\xa0\x03\x02\x01\x00\xa1\x0e0\x0c\x1b\x06krbtgt\x1b\x02NM\xa5\x11\x18\x0f19700101000000Z\xa7\x06\x02\x04\x1f\x1e\xb9\xd9\xa8\x170\x15\x02\x01\x12\x02\x01\x11\x02\x01\x10\x02\x01\x17\x02\x01\x01\x02\x01\x03\x02\x01\x02', { ports: '88', wrap: 3000 }, 'kerberos-sec netradio qemu-vlan sap-gui smpp', [
  ]),
  P('TCP', 'SMBProgNeg', '\x00\x00\x00\xa4\xffSMBr\x00\x00\x00\x00\x08\x01@\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00@\x06\x00\x00\x01\x00\x00\x81\x00\x02PC NETWORK PROGRAM 1.0\x00\x02MICROSOFT NETWORKS 1.03\x00\x02MICROSOFT NETWORKS 3.0\x00\x02LANMAN1.0\x00\x02LM1.2X002\x00\x02Samba\x00\x02NT LANMAN 1.0\x00\x02NT LM 0.12\x00', { r: 4, ports: '42,88,135,139,445,660,1025,1027,1031,1112,3006,3900,5000,5009,5432,5555,5600,7461,9102,9103,18182,27000-27010', wrap: 3000 }, 'anynet-sna as-signon nomachine-nx airport-admin afarianotify ajp13 bmc-tmart brassmonkey byond caigos-conductus caigos-pactor caigos-fundus caigos-paratus caigos-conspectus digitalwatchdog docbroker fastobjects-db flexlm greenplum h2 honeywell-hscodbcn http iperf3 kerberos-sec libvirt-rpc lorex-monitor metatrader microsoft-ds msrpc netbios-ssn remote-volume netradio nightwatchman omniback ouman-trend postgresql tcsd teradata tng-dts sap-gui serversettingsd spotify-login symantec-esm wins sap-its routersetup tally-census bacula-fd bacula-sd opsec-ufp spark lexmark-objectstore ftp vertica smpp', [
    M('netbios-ssn', '^\\0\\0\\0.\\xffSMBr\\0\\0\\0\\0\\x88..\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0@\\x06\\0\\0\\x01\\0\\x01\\xff\\xff\\0\\0$', 's', 13842, { p: 'Samba smbd', v: '4.6.2', cpe: ['cpe:/a:samba:samba:4.6.2'] }),
    M('postgresql', '^E\\0\\0\\0.S[^\\0]+\\0VFATAL\\0C0A000\\0Munsupported frontend protocol 65363', '', 14135, { s: 1, p: 'PostgreSQL DB', v: '9.6.0 or later', cpe: ['cpe:/a:postgresql:postgresql'] }),
  ]),
  P('TCP', 'X11Probe', 'l\x00\x0b\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 4, ports: '80,443,497,1550,2002,5302,6000-6020,7000,7100,7101,7777,8000', wrap: 3000 }, 'acti-control apcupsd fastcgi font-service modbus networkaudio retrospect rpcapd sphinx-search video X11 xfs giop domain gadu', [
  ]),
  P('TCP', 'FourOhFourRequest', 'GET /nice%20ports%2C/Tri%6Eity.txt%2ebak HTTP/1.0\r\n\r\n', { r: 6, ports: '80-85,88,2100,8000-8010,8080-8085,8880-8888,9999,49152', ssl: '443,4443,8443', wrap: 3000, fb: 'GetRequest' }, 'bittorrent-tracker http http-proxy raop rtsp scifinder upnp vnc-http', [
    M('http', '^HTTP/1\\.0 404 Not Found\\r\\n(?:[^<]+|<(?!/head>))*?<style>\\nbody \\{ background-color: #fcfcfc; color: #333333; margin: 0; padding:0; \\}\\nh1 \\{ font-size: 1\\.5em; font-weight: normal; background-color: #9999cc; min-height:2em; line-height:2em; border-bottom: 1px inset black; margin: 0; \\}\\nh1, p \\{ padding-left: 10px; \\}\\ncode\\.url \\{ background-color: #eeeeee; font-family:monospace; padding:0 2px;\\}\\n</style>', 's', 14398, { p: 'PHP cli server', v: '5.5 or later', cpe: ['cpe:/a:php:php'] }),
    M('http', '^HTTP/1\\.0 404 Not Found\\r\\n(?:[^<]+|<(?!/head>))*?<style>\\nbody \\{ background-color: #ffffff; color: #000000; \\}\\nh1 \\{ font-family: sans-serif; font-size: 150%; background-color: #9999cc; font-weight: bold; color: #000000; margin-top: 0;\\}\\n</style>', 's', 14399, { p: 'PHP cli server', v: '5.4', cpe: ['cpe:/a:php:php:5.4'] }),
  ]),
  P('TCP', 'LPDString', '\x01default\n', { r: 6, ports: '515,2947,3333,32211,19350', wrap: 3000 }, 'http fms-core printer rbnb rfactor-monitor gpsd winlog', [
  ]),
  P('TCP', 'LDAPSearchReq', '0\x84\x00\x00\x00-\x02\x01\x07c\x84\x00\x00\x00$\x04\x00\n\x01\x00\n\x01\x00\x02\x01\x00\x02\x01d\x01\x01\x00\x87\x0bobjectClass0\x84\x00\x00\x00\x00', { r: 6, ports: '256,257,389,390,1702,3268,3892,11711', ssl: '636,637,3269,11712', wrap: 3000 }, 'ldap', [
  ]),
  P('UDP', 'LDAPSearchReqUDP', '0\x84\x00\x00\x00-\x02\x01\x07c\x84\x00\x00\x00$\x04\x00\n\x01\x00\n\x01\x00\x02\x01\x00\x02\x01d\x01\x01\x00\x87\x0bobjectClass0\x84\x00\x00\x00\x00', { r: 8, ports: '389', wrap: 3000 }, 'ldap', [
  ]),
  P('TCP', 'LDAPBindReq', '0\x0c\x02\x01\x01`\x07\x02\x01\x02\x04\x00\x80\x00', { r: 6, ports: '256,257,389,390,1702,3268,3892,4035', ssl: '636,637,3269,4035', wrap: 3000 }, 'oo-defrag drobo-dsvc fw1-secureremote fw1-log ldap rse', [
    M('ldap', '^0E\\x02\\x01\\x01a@\\n\\x01\\x02\\x04\\0\\x049historical protocol version requested, use LDAPv3 instead', '', 14490, { p: 'OpenLDAP', v: '2.2.X - 2.3.X', cpe: ['cpe:/a:openldap:openldap'] }),
  ]),
  P('TCP', 'SIPOptions', 'OPTIONS sip:nm SIP/2.0\r\nVia: SIP/2.0/TCP nm;branch=foo\r\nFrom: <sip:nm@nm>;tag=root\r\nTo: <sip:nm2@nm2>\r\nCall-ID: 50000\r\nCSeq: 42 OPTIONS\r\nMax-Forwards: 70\r\nContent-Length: 0\r\nContact: <sip:nm@nm>\r\nAccept: application/sdp\r\n\r\n', { ports: '406,5060,8081,31337', ssl: '5061', w: 7500, wrap: 3000, fb: 'GetRequest' }, 'atalla honeypot http imsp rtsp telnet sip sip-proxy ssl/http irc-proxy upnp webdav xmpp yamaha-comm zabbix zeiss-axio', [
    M('sip-proxy', '^SIP/2\\.0 (?:[^\\r\\n]*\\r\\n(?!\\r\\n))*?Server: Asterisk PBX ([\\w._+~-]+)\\r\\n', 's', 14681, { p: 'Asterisk PBX', v: '$1', d: 'PBX', cpe: ['cpe:/a:digium:asterisk:$1'] }),
  ]),
  P('UDP', 'SIPOptions', 'OPTIONS sip:nm SIP/2.0\r\nVia: SIP/2.0/UDP nm;branch=foo;rport\r\nFrom: <sip:nm@nm>;tag=root\r\nTo: <sip:nm2@nm2>\r\nCall-ID: 50000\r\nCSeq: 42 OPTIONS\r\nMax-Forwards: 70\r\nContent-Length: 0\r\nContact: <sip:nm@nm>\r\nAccept: application/sdp\r\n\r\n', { ports: '5060', w: 7500, wrap: 3000 }, 'quic sip sip-proxy ws-discovery', [
    M('sip-proxy', '^SIP/2\\.0 (?:[^\\r\\n]*\\r\\n(?!\\r\\n))*?Server: Asterisk PBX ([\\w._+~-]+)\\r\\n', 's', 14746, { p: 'Asterisk PBX', v: '$1', d: 'PBX', cpe: ['cpe:/a:digium:asterisk:$1'] }),
    M('sip', '^SIP/2\\.0 ([-\\w\\s.]+)\\r\\n', '', 14764, { s: 1, i: 'SIP end point; Status: $1' }),
  ]),
  P('TCP', 'LANDesk-RC', 'TNMP\x04\x00\x00\x00TNME\x00\x00\x04\x00', { r: 6, ports: '1761-1763,2701,5709', wrap: 3000 }, 'landesk-rc spice', [
  ]),
  P('TCP', 'TerminalServer', '\x03\x00\x00\x0b\x06\xe0\x00\x00\x00\x00\x00', { r: 6, ports: '515,1028,1068,1503,1720,1935,2040,3388,3389', wrap: 3000 }, 'activefax arcserve-gdd ssl/consul-rpc H.323/Q.931 lineage-ii printer ms-wbt-server ms-wbt-server-proxy rtmp sybase-monitor trillian trustwave', [
    M('ms-wbt-server', '^\\x03\\0\\0\\x0b\\x06\\xd0\\0\\0\\x12.\\0$', 's', 14830, { p: 'Microsoft Terminal Service', o: 'Windows', cpe: ['cpe:/o:microsoft:windows'] }),
  ]),
  P('TCP', 'NCP', 'DmdT\x00\x00\x00\x17\x00\x00\x00\x01\x00\x00\x00\x00\x11\x11\x00\xff\x01\xff\x13', { r: 6, ports: '524,1200,1217,2000,3000-3006,3031,6802', wrap: 3000 }, 'audioworks jute ncp srun progress pigpio appleevents resin-watchdog smpp softplc tuxedo-wsl telnet textui', [
  ]),
  P('TCP', 'NotesRPC', ':\x00\x00\x00/\x00\x00\x00\x02\x00\x00@\x02\x0f\x00\x01\x00=\x05\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00/\x00\x00\x00\x00\x00\x00\x00\x00\x00@\x1f\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 6, ports: '130,427,1352,1972,7171,8728,22001', wrap: 3000 }, 'intersys-cache lotusnotes megaraid-monitor routeros-api rpcbind srvloc svrloc slp-srvreg slmp thrift-binary tibia xplorer pc-anywhere', [
  ]),
  P('TCP', 'DistCCD', 'DIST00000001ARGC00000005ARGV00000002ccARGV00000002-cARGV00000006nmap.cARGV00000002-oARGV00000006nmap.oDOTI00000000', { r: 8, ports: '3632', wrap: 3000 }, 'distccd', [
  ]),
  P('TCP', 'JavaRMI', 'JRMI\x00\x02K', { r: 7, ports: '706,999,1030,1035,1090,1098,1099,1100-1103,1129,1199,1234,1440,1981,2199,2809,3273,3333,3900,5520,5521,5580,5999,6060,6789,6996,7700,7800,7801,7878,7890,8050,8051,8085,8091,8205,8303,8642,8686,8701,8888-8890,8901-8903,8999,9001,9003-9005,9050,9090,9099,9300,9500,9711,9809,9810-9815,9875,9910,9991,9999,10001,10098,10099,10162,10990,11001,11099,11333,12000,13013,14000,15000,15001,15200,16000,17200,18980,20000,23791,26256,31099,32913,33000,37718,45230,47001,47002,50050,50500-50504', wrap: 3000 }, 'java-rmi gopro-json', [
  ]),
  P('TCP', 'Radmin', '\x01\x00\x00\x00\x01\x00\x00\x00\x08\x08', { r: 8, ports: '4899,9001', wrap: 3000 }, 'fcgiwrap radmin srcds', [
  ]),
  P('UDP', 'Sqlping', '\x02', { r: 6, ports: '1434,19131-19133', wrap: 3000, np: 1 }, 'ms-sql-m minecraft-pe', [
  ]),
  P('UDP', 'NTPRequest', '\xe3\x00\x04\xfa\x00\x01\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xc5O#Kq\xb1R\xf3', { ports: '123,5353,9100', wrap: 3000 }, 'ca-mq echo ntp nameserver mdns hbn3 sip', [
    M('ntp', '^[\\x24\\x64\\xa4]\\x01..............................................$', 's', 15005, { p: 'NTP', v: 'v4', i: 'primary server' }),
    M('ntp', '^[\\x24\\x64\\xa4][\\x02-\\x0f]..............................................$', 's', 15006, { p: 'NTP', v: 'v4', i: 'secondary server' }),
  ]),
  P('TCP', 'NessusTPv12', '< NTP/1.2 >\n', { r: 9, ports: '1241', ssl: '1241', wrap: 3000 }, 'nessus', [
  ]),
  P('TCP', 'NessusTPv11', '< NTP/1.1 >\n', { r: 9, ports: '1241', ssl: '1241', wrap: 3000 }, 'nessus', [
  ]),
  P('TCP', 'NessusTPv10', '< NTP/1.0 >\n', { r: 8, ports: '1241', ssl: '1241', wrap: 3000 }, 'http-proxy nessus zabbix', [
  ]),
  P('UDP', 'SNMPv1public', '0\x82\x00/\x02\x01\x00\x04\x06public\xa0\x82\x00 \x02\x04L3\xa7V\x02\x01\x00\x02\x01\x000\x82\x00\x100\x82\x00\x0c\x06\x08+\x06\x01\x02\x01\x01\x05\x00\x05\x00', { r: 4, ports: '161,260,3401', wrap: 3000 }, 'bittorrent-udp-tracker snmp echo', [
    M('snmp', '^0.*\\x02\\x01\\0\\x04\\x06public\\xa2.*\\x06\\x08\\+\\x06\\x01\\x02\\x01\\x01\\x05\\0\\x04[^\\0]([^\\0]+)', 's', 15075, { p: 'SNMPv1 server', i: 'public', h: '$1' }),
  ]),
  P('UDP', 'SNMPv3GetRequest', '0:\x02\x01\x030\x0f\x02\x02Ji\x02\x03\x00\xff\xe3\x04\x01\x04\x02\x01\x03\x04\x100\x0e\x04\x00\x02\x01\x00\x02\x01\x00\x04\x00\x04\x00\x04\x000\x12\x04\x00\x04\x00\xa0\x0c\x02\x027\xf0\x02\x01\x00\x02\x01\x000\x00', { r: 4, ports: '161,260,3401', wrap: 3000 }, 'echo H.323-gatekeeper-discovery snmp', [
    M('snmp', '^..\\x02\\x01\\x030.\\x02\\x02Ji\\x02.{3,4}\\x04\\x01.\\x02\\x01\\x03\\x04.{5,6}\\0\\x00\\x09', 's', 15098, { p: 'Cisco SNMP service' }),
  ]),
  P('TCP', 'WMSRequest', '\x01\x00\x00\xfd\xce\xfa\x0b\xb0\xa0\x00\x00\x00MMS\x14\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x12\x00\x00\x00\x01\x00\x03\x00\xf0\xf0\xf0\xf0\x0b\x00\x04\x00\x1c\x00\x03\x00N\x00S\x00P\x00l\x00a\x00y\x00e\x00r\x00/\x009\x00.\x000\x00.\x000\x00.\x002\x009\x008\x000\x00;\x00 \x00{\x000\x000\x000\x000\x00A\x00A\x000\x000\x00-\x000\x00A\x000\x000\x00-\x000\x000\x00a\x000\x00-\x00A\x00A\x000\x00A\x00-\x000\x000\x000\x000\x00A\x000\x00A\x00A\x000\x00A\x00A\x000\x00}\x00\x00\x00\xe0m\xdf_', { r: 6, ports: '1549,1755,5001,9090', wrap: 3000 }, 'afp dec-notes hl7-mlp jsonrpc shivahose slingbox slmp warcraft wms', [
  ]),
  P('TCP', 'oracle-tns', '\x00Z\x00\x00\x01\x00\x00\x00\x016\x01,\x00\x00\x08\x00\x7f\xff\x7f\x08\x00\x00\x00\x01\x00 \x00:\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x004\xe6\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00(CONNECT_DATA=(COMMAND=version))', { r: 7, ports: '1035,1521,1522,1525,1526,1574,1748,1754,14238,20000', wrap: 3000 }, 'http iscsi palm-hotsync oracle-tns dbsnmp oracle hp-radia winbox wow', [
  ]),
  P('UDP', 'xdmcp', '\x00\x01\x00\x02\x00\x01\x00', { r: 6, ports: '177', wrap: 3000 }, 'bacnet xdmcp tftp coap', [
  ]),
  P('UDP', 'AFSVersionRequest', '\x00\x00\x03\xe7\x00\x00\x00\x00\x00\x00\x00e\x00\x00\x00\x00\x00\x00\x00\x00\r\x05\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { ports: '7001,1719', wrap: 3000 }, 'afs dtls H.323-gatekeeper-discovery', [
  ]),
  P('TCP', 'mydoom', '\r\r', { r: 9, ports: '706,3127-3198', wrap: 3000 }, 'mydoom silc', [
  ]),
  P('TCP', 'WWWOFFLEctrlstat', 'WWWOFFLE STATUS\r\n', { r: 9, ports: '706,8081', wrap: 3000 }, 'http-proxy-ctrl silc', [
  ]),
  P('TCP', 'Verifier', 'Subscribe\n', { r: 8, ports: '1500', w: 11000, wrap: 3000 }, 'crossmatchverifier secure-socket', [
  ]),
  P('TCP', 'VerifierAdvanced', 'Query\n', { r: 8, ports: '1501', wrap: 3000 }, 'crossmatchverifier', [
  ]),
  P('TCP', 'Socks5', '\x05\x04\x00\x01\x02\x80\x05\x01\x00\x03\ngoogle.com\x00PGET / HTTP/1.0\r\n\r\n', { r: 8, ports: '199,1080,1090,1095,1100,1105,1109,3128,6588,6660-6669,7777,8000,8008,8010,8080,8088,9481', wrap: 3000 }, 'caldav fcp http http-proxy socks5', [
  ]),
  P('TCP', 'Socks4', '\x04\x01\x00\x16\x7f\x00\x00\x01root\x00', { r: 8, ports: '199,1080,1090,1095,1100,1105,1109,3128,6588,6660-6669,8000,8008,8080,8088', wrap: 3000 }, 'socks4 shell', [
  ]),
  P('TCP', 'OfficeScan', 'GET /?CAVIT HTTP/1.1\r\n\r\n', { r: 9, ports: '12345', wrap: 3000, fb: 'GetRequest' }, 'http', [
  ]),
  P('TCP', 'ms-sql-s', '\x12\x01\x004\x00\x00\x00\x00\x00\x00\x15\x00\x06\x01\x00\x1b\x00\x01\x02\x00\x1c\x00\x0c\x03\x00(\x00\x04\xff\x08\x00\x01U\x00\x00\x00MSSQLServer\x00H\x0f\x00\x00', { r: 7, ports: '1433', wrap: 3000 }, 'iscsi ms-sql-s', [
  ]),
  P('TCP', 'HELP4STOMP', 'HELP\n\n\x00', { r: 8, ports: '6163,61613', wrap: 3000 }, 'stomp', [
  ]),
  P('TCP', 'Memcache', 'stats\r\n', { r: 8, ports: '2181,11211', wrap: 3000 }, 'memcached zookeeper', [
  ]),
  P('TCP', 'beast2', '666', { r: 9, ports: '666,6666', wrap: 3000 }, 'backdoor', [
  ]),
  P('TCP', 'firebird', '\x00\x00\x00\x01\x00\x00\x00\x13\x00\x00\x00\x02\x00\x00\x00$\x00\x00\x00\x0bservice_mgr\x00\x00\x00\x00\x02\x00\x00\x00\x13\x01\x08scanner \x04\x05nmap \x06\x00\x00\x00\x00\x00\x08\x00\x00\x00\x01\x00\x00\x00\x02\x00\x00\x00\x03\x00\x00\x00\x02\x00\x00\x00\n\x00\x00\x00\x01\x00\x00\x00\x02\x00\x00\x00\x03\x00\x00\x00\x04', { r: 8, ports: '3050', wrap: 3000 }, 'firebird cisco-smartinstall', [
  ]),
  P('TCP', 'ibm-db2-das', '\x00\x00\x00\x00DB2DAS      \x01\x04\x00\x00\x00\x109z\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x0c\x00\x00\x00\x00\x00\x00\x0c\x00\x00\x00\x0c\x00\x00\x00\x04', { r: 8, ports: '523,9930-9934,9090,50000', wrap: 3000 }, 'ibm-db2 thrift-binary softether-rpc', [
  ]),
  P('TCP', 'ibm-db2', '\x01\xc2\x00\x00\x00\x04\x00\x00\xb6\x01\x00\x00SQLDB2RA\x00\x01\x00\x00\x04\x01\x01\x00\x05\x00\x1d\x00\x88\x00\x00\x00\x01\x00\x00\x80\x00\x00\x00\x01\t\x00\x00\x00\x01\x00\x00@\x00\x00\x00\x01\t\x00\x00\x00\x01\x00\x00@\x00\x00\x00\x01\x08\x00\x00\x00\x04\x00\x00@\x00\x00\x00\x01\x04\x00\x00\x00\x01\x00\x00@\x00\x00\x00@\x04\x00\x00\x00\x04\x00\x00@\x00\x00\x00\x01\x04\x00\x00\x00\x04\x00\x00@\x00\x00\x00\x01\x04\x00\x00\x00\x04\x00\x00@\x00\x00\x00\x01\x04\x00\x00\x00\x02\x00\x00@\x00\x00\x00\x01\x04\x00\x00\x00\x04\x00\x00@\x00\x00\x00\x01\x00\x00\x00\x00\x01\x00\x00@\x00\x00\x00\x00\x04\x00\x00\x00\x04\x00\x00\x80\x00\x00\x00\x01\x04\x00\x00\x00\x04\x00\x00\x80\x00\x00\x00\x01\x04\x00\x00\x00\x03\x00\x00\x80\x00\x00\x00\x01\x04\x00\x00\x00\x04\x00\x00\x80\x00\x00\x00\x01\x08\x00\x00\x00\x01\x00\x00@\x00\x00\x00\x01\x04\x00\x00\x00\x04\x00\x00@\x00\x00\x00\x01\x10\x00\x00\x00\x01\x00\x00\x80\x00\x00\x00\x01\x10\x00\x00\x00\x01\x00\x00\x80\x00\x00\x00\x01\x04\x00\x00\x00\x04\x00\x00@\x00\x00\x00\x01\t\x00\x00\x00\x01\x00\x00@\x00\x00\x00\x01\t\x00\x00\x00\x01\x00\x00\x80\x00\x00\x00\x01\x04\x00\x00\x00\x03\x00\x00\x80\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x04\x00\x00\x01\x00\x00\x80\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00@\x00\x00\x00\x01\x00\x00\x00\x00\x01\x00\x00@\x00\x00\x00\x00        \x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\xff\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xe4\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x7f', { r: 8, ports: '523,50000-50025,60000-60025', wrap: 3000 }, 'hbase ibm-db2', [
  ]),
  P('TCP', 'pervasive-relational', 'Client string for PARC version 1 Wire Encryption version 1\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 8, ports: '1583,3351', wrap: 3000 }, 'psql', [
  ]),
  P('TCP', 'pervasive-btrieve', '<\x00K\x00\x00\x00 \x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xff\xff\xff\x00\x00\n\x04\xa0\xbeS\x03UR\x00\x00<\x00\x00\x00\x05\x00\x00\x00\x00\x00\x00\x00\x00\x00\x1a\x00<\x00\x00\x00\x00\x00\n\x00\x00\x00\x00\x00', { r: 8, ports: '1583,3351', wrap: 3000 }, 'psql-btrieve', [
  ]),
  P('UDP', 'ibm-db2-das-udp', 'DB2GETADDR\x00SQL08010\x00', { r: 8, ports: '523', wrap: 3000 }, 'ibm-db2', [
  ]),
  P('TCP', 'ajp', '\x124\x00\x01\n', { r: 8, ports: '8008,8009', wrap: 3000 }, 'ajp13', [
  ]),
  P('UDP', 'DNS-SD', '\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\t_services\x07_dns-sd\x04_udp\x05local\x00\x00\x0c\x00\x01', { r: 4, ports: '5353', wrap: 3000 }, 'mdns hbn3 isakmp', [
  ]),
  P('TCP', 'hp-pjl', '\x1b%-12345X@PJL INFO ID\r\n\x1b%-12345X\r\n', { r: 9, ports: '9100-9107', wrap: 3000 }, 'hp-pjl', [
  ]),
  P('UDP', 'Citrix', '\x1e\x00\x010\x02\xfd\xa8\xe3\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { ports: '1604', wrap: 3000 }, 'icabrowser ntp openvpn', [
  ]),
  P('UDP', 'Kerberos', 'j\x81n0\x81k\xa1\x03\x02\x01\x05\xa2\x03\x02\x01\n\xa4\x81^0\\\xa0\x07\x03\x05\x00P\x80\x00\x10\xa2\x04\x1b\x02NM\xa3\x170\x15\xa0\x03\x02\x01\x00\xa1\x0e0\x0c\x1b\x06krbtgt\x1b\x02NM\xa5\x11\x18\x0f19700101000000Z\xa7\x06\x02\x04\x1f\x1e\xb9\xd9\xa8\x170\x15\x02\x01\x12\x02\x01\x11\x02\x01\x10\x02\x01\x17\x02\x01\x01\x02\x01\x03\x02\x01\x02', { ports: '88', wrap: 3000 }, 'kerberos-sec msrpc', [
  ]),
  P('UDP', 'SqueezeCenter', 'eIPAD\x00NAME\x00JSON\x00VERS\x00UUID\x00JVID\x06\x124Vx\x124', { r: 8, ports: '3483', wrap: 3000 }, 'squeezecenter', [
  ]),
  P('TCP', 'afp', '\x00\x03\x00\x01\x00\x00\x00\x00\x00\x00\x00\x02\x00\x00\x00\x00\x0f\x00', { r: 6, ports: '548', wrap: 3000 }, 'afp lsf-mbd pigpio', [
  ]),
  P('UDP', 'Quake1_server_info', '\x80\x00\x00\x0c\x02QUAKE\x00\x03', { r: 9, ports: '26000-26004', wrap: 3000 }, 'quake', [
  ]),
  P('UDP', 'Quake2_status', '\xff\xff\xff\xffstatus', { r: 8, ports: '27910-27914', wrap: 3000 }, 'quake2', [
  ]),
  P('UDP', 'Quake3_getstatus', '\xff\xff\xff\xffgetstatus', { r: 8, ports: '26000-26004,27960-27964,30720-30724,44400', wrap: 3000 }, 'quake3', [
  ]),
  P('UDP', 'Quake3_master_getservers', '\xff\xff\xff\xffgetservers 68 empty full', { r: 9, ports: '27950,30710', wrap: 3000 }, 'quake3-master', [
  ]),
  P('TCP', 'SqueezeCenter_CLI', 'serverstatus\r\n', { r: 8, ports: '9090', wrap: 3000 }, 'squeezecli', [
  ]),
  P('TCP', 'Arucer', '\xc2\xe5\xe5\xe5\x9e\xa0\xd7\xa4\xa6\xd0\xd5\xdd\xdc\xc8\xd6\xdd\xd7\xd5\xc8\xd1\xd6\x83\x80\xc8\xdd\xa4\xd1\xa1\xc8\xa4\xd2\xd5\xd7\xdd\xa3\xa4\xa1\xdd\xa6\xd7\xdd\x98\xe5', { r: 8, ports: '7777', wrap: 3000 }, 'arucer', [
  ]),
  P('UDP', 'serialnumberd', 'SNQUERY: 127.0.0.1:AAAAAA:xsvr', { r: 8, ports: '626', wrap: 3000 }, 'serialnumber', [
  ]),
  P('TCP', 'dominoconsole', '#ST\n', { r: 8, ssl: '2050', wrap: 3000 }, 'dominoconsole', [
  ]),
  P('TCP', 'informix', '\x00\x94\x01<\x00\x00\x00d\x00e\x00\x00\x00=\x00\x06IEEEM\x00\x00lsqlexec\x00\x00\x00\x00\x00\x00\x069.280\x00\x00\x0cRDS#R000000\x00\x00\x05sqli\x00\x00\x00\x013\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x05nmap\x00\x00\x05nmap\x00ol\x00\x00\x00\x00\x00\x00\x00\x00\x00=tlitcp\x00\x00\x00\x00\x00\x01\x00h\x00\x0b\x00\x00\x00\x03\x00\x05nmap\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00j\x00\x00\x00\x7f', { r: 8, ports: '1526,9088-9100', wrap: 3000 }, 'informix', [
  ]),
  P('TCP', 'drda', '\x002\xd0\x01\x00\x01\x00,\x10A\x00\x04\x11^\x00\x04\x11m\x00\x04\x11Z\x00\x18\x14\x04\x14\x03\x00\x07$\x07\x00\x08$\x0f\x00\x08\x14@\x00\x08\x14t\x00\x08\x00\x04\x11G', { r: 8, ports: '50000,60000,1526,1527,9088-9100', wrap: 3000 }, 'drda oo-defrag', [
  ]),
  P('TCP', 'ibm-mqseries', 'TSH \x00\x00\x00\xec\x01\x011\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x11\x04\xb8\x00\x00ID  \n&\x00\x00\x00\x00\x00\x00\x00\x00\x7f\xf6\x06@\x00\x00\x00\x00\x00\x00SYSTEM.ADMIN.SVRCONNQ\x00\x04\xb8nmap-probe                                      \x00\x00\x00\x01\x00j\x00\x00\x00\xff\x00\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\x00\x00\x00\x00\x00\x00\x00\x00\x00\n\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02MQJB00000000CANNED_DATA                                     ', { r: 8, ports: '1414-1420', wrap: 3000 }, 'ibm-mqseries', [
  ]),
  P('TCP', 'apple-iphoto', 'GET /server-info HTTP/1.1\r\nClient-DPAP-Version: 1.1\r\nUser-Agent: iPhoto/9.1.1  (Macintosh; N; PPC)\r\n\r\n', { r: 8, ports: '8770', wrap: 3000 }, 'apple-iphoto', [
  ]),
  P('TCP', 'ZendJavaBridge', '\x00\x00\x00\x1f\x00\x00\x00\x00\x00\x00\x00\x0cGetClassName\x00\x00\x00\x02\x04\x00\x00\x00\x00\x01\x00', { r: 9, ports: '5000,5001,5002,10001-10003', wrap: 3000 }, 'h.239 siemens-logo mitsubishi-qj71e71 sybase-adaptive sybase-monitor zend-java-bridge', [
  ]),
  P('UDP', 'BackOrifice', '\xcec\xd1\xd2\x16\xe7\x13\xcf8\xa5\xa5\x86\xb2uK\x99\xaa2X', { r: 9, ports: '31337', wrap: 3000 }, 'BackOrifice', [
  ]),
  P('TCP', 'gkrellm', 'gkrellm 0.0.0', { r: 9, ports: '19150', wrap: 3000 }, 'gkrellm', [
  ]),
  P('TCP', 'metasploit-xmlrpc', '<?xml version="1.0" ?><methodCall><methodName>nmap.probe</methodName></methodCall>\n\x00', { r: 9, ports: '9390,55553', ssl: '55553', wrap: 3000 }, 'metasploit-xmlrpc omp', [
  ]),
  P('TCP', 'mongodb', 'A\x00\x00\x00:0\x00\x00\xff\xff\xff\xff\xd4\x07\x00\x00\x00\x00\x00\x00test.$cmd\x00\x00\x00\x00\x00\xff\xff\xff\xff\x1b\x00\x00\x00\x01serverStatus\x00\x00\x00\x00\x00\x00\x00\xf0?\x00', { r: 8, ports: '9001,27017,49153', wrap: 3000 }, 'mongodb', [
  ]),
  P('UDP', 'sybaseanywhere', '\x1b\x00\x00=\x00\x00\x00\x00\x12CONNECTIONLESS_TDS\x00\x00\x00\x01\x00\x00\x04\x00\x05\x00\x05\x00\x00\x01\x02\x00\x00\x03\x01\x01\x04\x08\x00\x00\x00\x00\x00\x00\x00\x00\x07\x02\x04\xb1', { r: 7, ports: '2638', wrap: 3000 }, 'sybaseanywhere', [
  ]),
  P('UDP', 'vuze-dht', '\xff\xf0\x97\r.`\xd1o\x00\x00\x04\x00\x00U\xab\xec2\x00\x00\x00\x00\x002\x04\n\x00\xc8u\xf8\x16\x00\\\xb9e\x00\x00\x00\x00N\xd1\xf5(', { r: 8, ports: '17555,49152-49156', wrap: 3000 }, 'vuze-dht', [
  ]),
  P('UDP', 'pc-anywhere', 'NQ', { r: 8, ports: '5632', wrap: 3000 }, 'pc-anywhere', [
  ]),
  P('UDP', 'pc-duo', '\x00\x80\x80\x08\xff\x00', { r: 8, ports: '1505', wrap: 3000 }, 'pc-duo', [
  ]),
  P('UDP', 'pc-duo-gw', ' \x90\x80\x08\xff\x00', { r: 8, ports: '2303', wrap: 3000 }, 'pc-duo-gw', [
  ]),
  P('TCP', 'redis-server', '*1\r\n$4\r\ninfo\r\n', { r: 8, ports: '6379', wrap: 3000 }, 'redis', [
  ]),
  P('UDP', 'memcached', '\x00\x01\x00\x00\x00\x01\x00\x00stats\r\n', { r: 8, ports: '11211', wrap: 3000 }, 'memcached', [
  ]),
  P('TCP', 'riak-pbc', '\x00\x00\x00\x01\x07', { r: 8, ports: '8087', wrap: 3000 }, 'riak-pbc', [
  ]),
  P('TCP', 'tarantool', 'show info\r\n', { r: 8, ports: '9001,33015', wrap: 3000 }, 'tarantool haproxy-stats', [
  ]),
  P('TCP', 'couchbase-data', '\x80\x10\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x15\xf0\xd1b\x00\x00\x00\x00\x00\x00\x00\x00', { r: 8, ports: '11210', wrap: 3000 }, 'couchbase-tap', [
  ]),
  P('TCP', 'epmd', '\x00\x01n', { r: 8, ports: '4369', wrap: 3000 }, 'epmd', [
  ]),
  P('TCP', 'vp3', 'vp3', { r: 8, ports: '6666', wrap: 3000 }, 'vp3', [
  ]),
  P('TCP', 'kumo-server', '\x94\x00\xcd\xef\xd1a\x91\x03', { r: 8, ports: '3333,19800,19700,59100', wrap: 3000 }, 'kumo-server kumo-manager dec-notes directfb rhpp upnp', [
  ]),
  P('TCP', 'metasploit-msgrpc', 'GET /api HTTP/1.0\r\n\r\n', { r: 9, ports: '50505,55552', ssl: '3790', wrap: 3000 }, 'metasploit-msgrpc', [
  ]),
  P('UDP', 'svrloc', '\x02\x01\x00\x006 \x00\x00\x00\x00\x00\x01\x00\x02en\x00\x00\x00\x15service:service-agent\x00\x07default\x00\x00\x00\x00', { r: 8, ports: '427', wrap: 3000 }, 'svrloc', [
  ]),
  P('TCP', 'hazelcast-http', 'GET /hazelcast/rest/cluster HTTP/1.0\r\n\r\n\r\n', { r: 9, ports: '5701-5709', wrap: 3000 }, 'hazelcast', [
  ]),
  P('TCP', 'minecraft-ping', '\xfe\x01', { r: 8, ports: '25565', wrap: 3000 }, 'minecraft minecraft-classic', [
  ]),
  P('TCP', 'erlang-node', '\x00\x0bn\x00\x00\x00\x00\x01\x04nm@p', { r: 9, wrap: 3000 }, 'erlang-node', [
  ]),
  P('UDP', 'Murmur', '\x00\x00\x00\x00abcdefgh', { r: 9, ports: '64738', wrap: 3000 }, 'murmur', [
  ]),
  P('UDP', 'Ventrilo', '\x01\xe7\xe5u1\xa3\x17\x0b!\xcf\xbf+\x99N\xdd\x19\xac\xde\x08_\x8b$\n\x11\x19\xb6so\xad(\x13\xd2\n\xb9\x12u', { r: 9, ports: '3784', wrap: 3000 }, 'ventrilo', [
  ]),
  P('TCP', 'teamspeak-tcpquery-ver', 'ver\r\n', { r: 9, ports: '51234,9998', wrap: 3000 }, 'teamspeak-tcpquery uptime-agent', [
  ]),
  P('UDP', 'TeamSpeak2', '\xf4\xbe\x03\x00\x00\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x002x\xba\x85\tTeamSpeak\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\nWindows XP\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x00\x00 \x00<\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x08nickname\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 9, ports: '8767', wrap: 3000 }, 'teamspeak2', [
  ]),
  P('UDP', 'TeamSpeak3', '\x05\xca\x7f\x16\x9c\x11\xf9\x89\x00\x00\x00\x00\x02\x9dt\x8bE\xaa{\xef\xb9\x9e\xfe\xad\x08\x19\xba\xcfA\xe0\x16\xa22l\xf3\xcf\xf4\x8e<D\x83\xc8\x8dQEo\x90\x95#>\x00\x97+\x1cq\xb2N\xc0a\xf1\xd7o\xc5~\xf6HR\xbf\x82j\xa2;e\xaa\x18z\x178\xc3\x81\'\xc3G\xfc\xa75\xba\xfc\x0f\x9d\x9dr$\x9d\xfc\x02\x17mk\xb1-r\xc6\xe3\x17\x1c\x95\xd9i\x99W\xce\xdd\xdf\x05\xdc\x03\x94V\x04:\x14\xe5\xad\x9a+\x140:#\xa3%\xad\xe8\xe69\x8a\x85*\xc6\xdf\xe5]-\xa0/]\x9c\xd7+$\xfb\xb0\x9c\xc2\xba\x89\xb4\x1b\x17\xa2\xb6', { r: 8, ports: '9987', wrap: 3000 }, 'ts3', [
  ]),
  P('TCP', 'xmlsysd', 'init\noff all\non identity version\nsend\nquit\n', { r: 9, ports: '7887', wrap: 3000 }, 'xmlsysd', [
  ]),
  P('UDP', 'FreelancerStatus', '\x00\x02\xf1&\x01&\xf0\x90\xa6\xf0&WN\xac\xa0\xec\xf8h\xe4\x8d!', { r: 9, ports: '2302', wrap: 3000 }, 'freelancer', [
  ]),
  P('UDP', 'ASE', 's', { r: 9, ports: '1258,2126,3123,12444,13200,23196,26000,27138,27244,27777,28138', wrap: 3000 }, 'allseeingeye', [
  ]),
  P('UDP', 'AndroMouse', 'AMSNIFF', { r: 9, ports: '8888', wrap: 3000 }, 'AndroMouse', [
  ]),
  P('UDP', 'AirHID', 'from:airhid', { r: 9, ports: '13246', wrap: 3000 }, 'AirHID', [
  ]),
  P('UDP', 'NetMotionMobility', '\x00@P\x00\x00\x00\x00\x85]\xb4\x91(\x00\x00\x00\x00\x00\x01|\x91@\x00\x00\x00\xaa9\xdaB7e\xcf\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 7, ports: '5008', wrap: 3000 }, 'NetMotionMobility', [
  ]),
  P('TCP', 'docker', 'GET /version HTTP/1.1\r\n\r\n', { r: 8, ports: '2375,2379,2380', ssl: '2376', wrap: 3000 }, 'docker', [
  ]),
  P('TCP', 'tor-versions', '\x00\x00\x07\x00\x08\x00\x03\x00\x04\x00\x05\x00\x06', { r: 8, ssl: '443,9001,9002', wrap: 3000 }, 'tor-orport', [
  ]),
  P('TCP', 'TLS-PSK', '\x16\x03\x00\x00u\x01\x00\x00q\x03\x03U8*bETXSJDSZNHMDFAONDKJXXZYZHWHR\x00\x000\x00\x8a\x00\x8b\x00\x8c\x00\x8d\x00\x8e\x00\x8f\x00\x90\x00\x91\x00\x92\x00\x93\x00\x94\x00\x95\x00\xa8\x00\xa9\x00\xaa\x00\xab\x00\xac\x00\xad\x00\xae\x00\xaf\x00\xb2\x00\xb3\x00\xb6\x00\xb7\x01\x00\x00\x18\x00\r\x00\x14\x00\x12\x00\x01\x00\x02\x00\x03\x01\x01\x01\x02\x01\x03\x02\x01\x02\x02\x02\x03', { r: 9, ports: '27036', wrap: 3000 }, 'ssl/steam ssl', [
  ]),
  P('TCP', 'NJE', '\xd6\xd7\xc5\xd5@@@@\xc6\xc1\xd2\xc5@@@@\x00\x00\x00\x00\xc6\xc1\xd2\xc5@@@@\x00\x00\x00\x00\x00', { r: 9, ports: '175', ssl: '2252', wrap: 3000 }, 'nje', [
  ]),
  P('TCP', 'tn3270', '\xff\xfb\x18\xff\xfa\x18\x00IBM-3279-4-E\xff\xf0\xff\xfb\x19\xff\xfd\x19\xff\xfb\x00\xff\xfd\x00', { r: 8, ports: '23,2323,2023,623', ssl: '992', wrap: 3000 }, 'tn3270 telnet', [
  ]),
  P('TCP', 'giop', 'GIOP\x01\x00\x01\x00$\x00\x00\x00\x00\x00\x00\x00\x01\x00\x00\x00\x01\x00\x00\x00\x06\x00\x00\x00abcdef\x00\x00\x04\x00\x00\x00get\x00\x00\x00\x00\x00', { r: 7, ports: '2481', ssl: '2482', wrap: 3000 }, 'giop iscsi', [
  ]),
  P('TCP', 'OpenVPN', '\x00\x0e87\xa5&\x08\xa2\x1b\xa0\xb1\x00\x00\x00\x00\x00', { r: 9, ports: '1194,443,500', wrap: 3000 }, 'openvpn', [
  ]),
  P('UDP', 'OpenVPN', '8d\xc1x\x01\xb8\x9b\xcb\x8f\x00\x00\x00\x00\x00', { r: 8, ports: '1194,443,500', wrap: 3000 }, 'openvpn isakmp', [
  ]),
  P('TCP', 'pcworx', '\x01\x01\x00\x1a\x00\x00\x00\x00x\x80\x00\x03\x00\x0cIBETH01N0_M\x00', { r: 9, ports: '1962', wrap: 3000 }, 'pcworx', [
  ]),
  P('TCP', 'proconos', '\xcc\x01\x00\x0b@\x02\x00\x00G\xee', { r: 9, ports: '20547', wrap: 3000 }, 'proconos echo', [
  ]),
  P('TCP', 'niagara-fox', 'fox a 1 -1 fox hello\n{\nfox.version=s:1.0\nid=i:1\n};;\n', { r: 9, ports: '1911', ssl: '4911', wrap: 3000 }, 'niagara-fox', [
  ]),
  P('TCP', 'mqtt', '\x10\x10\x00\x04MQTT\x04\x02\x00\x1e\x00\x04nmap', { r: 9, ports: '1883', ssl: '8883', wrap: 3000 }, 'mqtt', [
    M('mqtt', '^\\x20\\x02\\x00.$', '', 16436),
  ]),
  P('UDP', 'ipmi-rmcp', '\x06\x00\xff\x07\x00\x00\x00\x00\x00\x00\x00\x00\x00\t \x18\xc8\x81\x008\x8e\x04\xb5', { r: 8, ports: '623', wrap: 3000 }, 'asf-rmcp', [
  ]),
  P('UDP', 'coap-request', '@\x01\x01\xce\xbb.well-known\x04core', { r: 9, ports: '5683', ssl: '5684', wrap: 3000 }, 'coap', [
  ]),
  P('UDP', 'DTLSSessionReq', '\x16\xfe\xff\x00\x00\x00\x00\x00\x00\x00\x00\x006\x01\x00\x00*\x00\x00\x00\x00\x00\x00\x00*\xfe\xfd\x00\x00\x00\x00|w@\x1e\x8a\xc8"\xa0\xa0\x18\xff\x93\x08\xca\xac\nd/\xc9"d\xbc\x08\xa8\x16\x89\x190\x00\x00\x00\x02\x00/\x01\x00', { r: 2, ports: '443,853,3391,4433,4740,5349,5684,5868,6514,6636,8232,10161,10162,12346,12446,12546,12646,12746,12846,12946,13046', wrap: 3000 }, 'dtls', [
    M('dtls', '^\\x16\\xfe\\xff\\0\\0\\0\\0\\0\\0\\0\\0..\\x03...\\0\\0\\0\\0\\0...\\xfe\\xff.', '', 16470),
  ]),
  P('TCP', 'iperf3', '0000000000000000000000000000000000000\x00\x00\x00\x00', { r: 9, ports: '5201', wrap: 3000 }, 'iperf3', [
    M('iperf3', '^\\t$', '', 16485),
  ]),
  P('UDP', 'QUIC', '\r\x89\xc1\x9c\x1c*\xff\xfc\xf1Q999\x00', { r: 6, ports: '80,443', wrap: 3000 }, 'quic', [
  ]),
  P('TCP', 'VersionRequest', 'VERSION', { r: 8, ports: '3310', wrap: 3000 }, 'clam', [
  ]),
  P('TCP', 'NoMachine', 'NXSH-5.6.7\n', { r: 9, ports: '4000', wrap: 3000 }, 'nomachine-nx', [
  ]),
  P('TCP', 'JMON', 'CONNECT01 v09\n', { r: 9, ports: '6715', ssl: '6715', wrap: 3000 }, 'jmon', [
  ]),
  P('TCP', 'LibreOfficeImpressSCPair', 'LO_SERVER_CLIENT_PAIR\nNmap\n0000\n\n', { r: 9, ports: '1599', wrap: 3000 }, 'impress-remote', [
  ]),
  P('UDP', 'ARD', '\x00\x14\x00\x01\x03', { r: 8, ports: '3283', wrap: 3000 }, 'netassistant', [
  ]),
  P('TCP', 'LSCP', 'GET SERVER INFO\r\n', { r: 9, ports: '8888', wrap: 3000 }, 'lscp', [
  ]),
  P('TCP', 'rotctl', 'get_info\n', { r: 9, ports: '4533', wrap: 3000 }, 'rotctld', [
  ]),
  P('UDP', 'UbiquitiDiscoveryv1', '\x01\x00\x00\x00', { r: 9, ports: '10001', wrap: 3000 }, 'ubiquiti-discovery', [
  ]),
  P('UDP', 'UbiquitiDiscoveryv2', '\x02\x08\x00\x00', { r: 9, ports: '10001', wrap: 3000 }, 'ubiquiti-discovery', [
  ]),
  P('TCP', 'SharpTV', 'TVNM1   \rMNRD1   \rSWVN1   \rIPPV1   \r', { r: 9, ports: '10002', wrap: 3000 }, 'sharp-remote', [
  ]),
  P('TCP', 'adbConnect', 'CNXN\x00\x00\x00\x01\x00\x10\x00\x00\x07\x00\x00\x002\x02\x00\x00\xbc\xb1\xa7\xb1host::\x00', { r: 8, ports: '5555', wrap: 3000 }, 'adb', [
  ]),
  P('TCP', 'piholeVersion', '>version\n', { r: 9, ports: '4711', wrap: 3000 }, 'pi-hole-stats', [
  ]),
  P('TCP', 'teamtalk-login', 'login\n', { r: 9, ports: '10333', wrap: 3000 }, 'teamtalk', [
  ]),
  P('TCP', 'insteonPLM', '\x02`', { r: 9, ports: '9761', wrap: 3000 }, 'insteon-plm', [
  ]),
  P('UDP', 'DHCP_INFORM', '\x01\x01\x06\x00\x01#Eg\x00\x00\x00\x00\xff\xff\xff\xff\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x0e5\xd4\xd8Q\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00c\x82Sc5\x01\x08\xff', { r: 8, ports: '67', wrap: 3000 }, '', [
  ]),
  P('UDP', 'TFTP_GET', '\x00\x01r7tftp.txt\x00octet\x00', { r: 8, ports: '69', wrap: 3000 }, '', [
  ]),
  P('UDP', 'ONCRPC_CALL', '>\xec\xe3\xca\x00\x00\x00\x00\x00\x00\x00\x02\x00\xbcaN\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 8, ports: '111,2049,4045,32768-65535', wrap: 3000 }, '', [
  ]),
  P('UDP', 'NTP_REQ', '\xd9\x00\n\xfa\x00\x00\x00\x00\x00\x01\x04\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xc6\xf1^\xdbx\x00\x00\x00', { r: 8, ports: '123', wrap: 3000 }, '', [
  ]),
  P('UDP', 'DCERPC_CALL', '\x05\x00\x0b\x03\x10\x00\x00\x00H\x00\x00\x00\x01\x00\x00\x00\xb8\x10\xb8\x10\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x01\x00\x01#Eg\x89\xab\xcd\xef\x01#Eg\x89\xab\xcd\xef\xe7\x03\x00\x00\xfe\xdc\xba\x98vT2\x10\x01#Eg\x89\xab\xcd\xef\xe7\x03\x00\x00', { r: 8, ports: '135,1025-1199', wrap: 3000 }, '', [
  ]),
  P('UDP', 'CIFS_NS_UC', '\x01\x91\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00 CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\x00\x00!\x00\x01', { r: 8, ports: '137', wrap: 3000 }, '', [
  ]),
  P('UDP', 'CIFS_NS_BC', '\x01\x91\x00\x10\x00\x01\x00\x00\x00\x00\x00\x00 CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\x00\x00!\x00\x01', { r: 8, ports: '137', wrap: 3000 }, '', [
  ]),
  P('UDP', 'IKE_MAIN_MODE', '\x00\x11"3DUfw\x00\x00\x00\x00\x00\x00\x00\x00\x01\x10\x02\x00\x00\x00\x00\x00\x00\x00\x00\xc0\x00\x00\x00\xa4\x00\x00\x00\x01\x00\x00\x00\x01\x00\x00\x00\x98\x01\x01\x00\x04\x03\x00\x00$\x01\x01\x00\x00\x80\x01\x00\x05\x80\x02\x00\x02\x80\x03\x00\x01\x80\x04\x00\x02\x80\x0b\x00\x01\x00\x0c\x00\x04\x00\x00\x00\x01\x03\x00\x00$\x02\x01\x00\x00\x80\x01\x00\x05\x80\x02\x00\x01\x80\x03\x00\x01\x80\x04\x00\x02\x80\x0b\x00\x01\x00\x0c\x00\x04\x00\x00\x00\x01\x03\x00\x00$\x03\x01\x00\x00\x80\x01\x00\x01\x80\x02\x00\x02\x80\x03\x00\x01\x80\x04\x00\x02\x80\x0b\x00\x01\x00\x0c\x00\x04\x00\x00\x00\x01\x00\x00\x00$\x04\x01\x00\x00\x80\x01\x00\x01\x80\x02\x00\x01\x80\x03\x00\x01\x80\x04\x00\x02\x80\x0b\x00\x01\x00\x0c\x00\x04\x00\x00\x00\x01', { r: 8, ports: '500', wrap: 3000 }, '', [
  ]),
  P('UDP', 'IPSEC_START', '1\'\xfc\xb08\x10\x9e\x89\x00\x00\x00\x00\x00\x00\x00\x00\x01\x10\x02\x00\x00\x00\x00\x00\x00\x00\x00\xcc\r\x00\x00\\\x00\x00\x00\x01\x00\x00\x00\x01\x00\x00\x00P\x01\x01\x00\x02\x03\x00\x00$\x01\x01\x00\x00\x80\x01\x00\x05\x80\x02\x00\x02\x80\x04\x00\x02\x80\x03\x00\x03\x80\x0b\x00\x01\x00\x0c\x00\x04\x00\x00\x0e\x10\x00\x00\x00$\x02\x01\x00\x00\x80\x01\x00\x05\x80\x02\x00\x01\x80\x04\x00\x02\x80\x03\x00\x03\x80\x0b\x00\x01\x00\x0c\x00\x04\x00\x00\x0e\x10\r\x00\x00\x18\x1e+Qi\x05\x99\x1c}|\x96\xfc\xbf\xb5\x87\xe4a\x00\x00\x00\x04\r\x00\x00\x14@H\xb7\xd5n\xbc\xe8\x85%\xe7\xde\x7f\x00\xd6\xc2\xd3\r\x00\x00\x14\x90\xcb\x80\x91>\xbbin\x08c\x81\xb5\xecB{\x1f\x00\x00\x00\x14&$M8\xed\xdba\xb3\x17*6\xe3\xd0\xcf\xb8\x19', { r: 8, ports: '500', wrap: 3000 }, '', [
  ]),
  P('UDP', 'RIPv1', '\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x10', { r: 8, ports: '520', wrap: 3000 }, '', [
  ]),
  P('UDP', 'RMCP_ASF_PING', '\x06\x00\xff\x06\x00\x00\x11\xbe\x80\x00\x00\x00', { r: 9, ports: '623', wrap: 3000 }, '', [
  ]),
  P('UDP', 'OPENVPN_PKI', '8\x01\x02\x03\x04\x05\x06\x07\x08\x00\x00\x00\x00', { r: 9, ports: '1194', wrap: 3000 }, '', [
  ]),
  P('UDP', 'RADIUS_ACCESS', '\x01\x00\x00\x14\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 8, ports: '1645,1812', wrap: 3000 }, '', [
  ]),
  P('UDP', 'L2TP_ICRQ', '\xc8\x02\x00<\x00\x00\x00\x00\x00\x00\x00\x00\x80\x08\x00\x00\x00\x00\x00\x01\x80\x08\x00\x00\x00\x02\x01\x00\x80\x0e\x00\x00\x00\x07nxp-scan\x80\n\x00\x00\x00\x03\x00\x00\x00\x03\x80\x08\x00\x00\x00\t\x00\x00', { r: 8, ports: '1701', wrap: 3000 }, '', [
  ]),
  P('UDP', 'UPNP_MSEARCH', 'M-SEARCH * HTTP/1.1\r\nHost: 239.255.255.250:1900\r\nMan: "ssdp:discover"\r\nMX: 5\r\nST: ssdp:all\r\n\r\n', { r: 8, ports: '1900', wrap: 3000 }, '', [
  ]),
  P('UDP', 'NFSPROC_NULL', '\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x01\x86\xa3\x00\x00\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 8, ports: '2049', wrap: 3000 }, '', [
  ]),
  P('UDP', 'GPRS_GTPv1', '2\x01\x00\x04\x00\x00B\x00\x137\x00\x00', { r: 9, ports: '2123,2152', wrap: 3000 }, '', [
  ]),
  P('UDP', 'GPRS_GTPv2prime', 'N\x01\x00\x04\xde\xfe\xc8\x00', { r: 8, ports: '3386', wrap: 3000 }, '', [
  ]),
  P('UDP', 'GPRS_GTPv2', 'N\x01\x00\x04\xde\xfe\xc8\x00', { r: 8, ports: '2123,2152', wrap: 3000 }, '', [
  ]),
  P('UDP', 'STUN_BIND', '\x00\x01\x00\x00!\x12\xa4B\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00', { r: 8, ports: '3478', wrap: 3000 }, '', [
  ]),
  P('UDP', 'STD_DISCOVER', '[PROBE] 0000', { r: 8, ports: '6481', wrap: 3000 }, '', [
  ]),
  P('UDP', 'NAT_PMP_ADDR', '\x00\x00', { r: 8, ports: '5351', wrap: 3000 }, '', [
  ]),
  P('UDP', 'DNS_SD_QU', '\x00\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\t_services\x07_dns-sd\x04_udp\x05local\x00\x00\x0c\x80\x01', { r: 8, ports: '5353', wrap: 3000 }, '', [
  ]),
  P('UDP', 'PCANY_STATUS', 'ST', { r: 8, ports: '5632', wrap: 3000 }, '', [
  ]),
  P('UDP', 'UT2K_PING', 'None\x00', { r: 8, ports: '7777', wrap: 3000 }, '', [
  ]),
  P('UDP', 'AMANDA_NOOP', 'Amanda 2.6 REQ HANDLE 000-00000000 SEQ 0\nSERVICE noop\n', { r: 8, ports: '10080', wrap: 3000 }, '', [
  ]),
  P('UDP', 'WDB_TARGET_PING', '\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02UUUU\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xffU\x13\x00\x00\x000\x00\x00\x00\x01\x00\x00\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00', { r: 8, ports: '17185', wrap: 3000 }, '', [
  ]),
  P('UDP', 'WDB_TARGET_CONNECT', 'r7r7\x00\x00\x00\x00\x00\x00\x00\x02UUUU\x00\x00\x00\x01\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\xff\xffU\x10\x00\x00\x00<\x00\x00\x00\x03\x00\x00\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00', { r: 9, ports: '17185', wrap: 3000 }, '', [
  ]),
  P('UDP', 'KADEMLIA_PING', '\xe4`', { r: 8, ports: '4665,4666,4672,6429', wrap: 3000 }, '', [
  ]),
  P('UDP', 'TS3INIT1', 'TS3INIT1\x00e\x00\x00\x88\n9{\x0f\x00[Ur\xef\xdcx2k\x00\x00\x00\x00\x00\x00\x00\x00', { r: 9, ports: '9987', wrap: 3000 }, '', [
  ]),
  P('UDP', 'MEMCACHED_VERSION', '\x00\x01\x00\x00\x00\x01\x00\x00version\r\n', { r: 9, ports: '11211', wrap: 3000 }, '', [
  ]),
  P('UDP', 'STEAM', '\xff\xff\xff\xffTSourceEngineQuery\x00', { r: 8, ports: '27015-27030', wrap: 3000 }, '', [
  ]),
  P('UDP', 'TRIN00_UNIX_PING', 'png l44adsl', { r: 9, ports: '27444', wrap: 3000 }, '', [
  ]),
  P('UDP', 'BO_PING', '\xcec\xd1\xd2\x16\xe7\x13\xcf8\xa5\xa5\x86\xb2uK\x99\xaa2X', { r: 9, ports: '31337', wrap: 3000 }, '', [
  ]),
  P('UDP', 'TRIN00_WIN_PING', 'png []..Ks', { r: 9, ports: '34555', wrap: 3000 }, '', [
  ]),
  P('UDP', 'BECKHOFF_ADS', '\x03f\x14q\x00\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x01\x01\x10\'\x00\x00\x00\x00', { r: 8, ports: '48899', wrap: 3000 }, '', [
  ]),
] };
