// 知識庫：高可用與維運
export const OPS = [
  {
    id: 'troubleshooting', t: '故障排除的方法', en: 'Troubleshooting methodology', cat: 'ops', keys: ['故障排除', '封包追蹤'], tags: ['封包擷取', '故障排除', '除錯', 'show 指令', 'shutdown'],
    sum: '先確定症狀與範圍，再一層一層縮小：從實體層往上、或從中間（ping 閘道）切一半，每次只改一個地方並重新測試。',
    body: [
      '問對問題：誰不通（一台、一個網段、全部）？到哪裡不通（同網段、閘道、外面）？什麼時候開始的、最近改了什麼？',
      '在這個遊戲裡，「封包追蹤」會一站一站列出封包走到哪裡、在哪裡被丟掉、原因是什麼；通常從最後一站往回看就找得到問題。',
    ],
    steps: { t: '由下往上的檢查清單', items: ['實體層：線有沒有接、有沒有燈號、速率雙工、錯誤計數器。', '第二層：VLAN 對不對、Trunk 有沒有放行、STP 有沒有擋、MAC / ARP 學不學得到。', '第三層：IP / 遮罩 / 閘道、路由表（去程與回程）、ACL。', '第四層以上：連接埠、防火牆政策、NAT、服務本身有沒有在跑、DNS。'] },
    see: ['osi', 'icmp', 'crc'],
  },
  {
    id: 'oob', t: '帶外管理與 Console', en: 'Out-of-band management / console', cat: 'ops', keys: ['帶外管理', 'Console', 'Console 線', 'mgmt0', 'Mgmt-vrf', 'source-interface', '跳板', 'ssh -l'], tags: ['帶外管理', 'Console', 'mgmt0', 'Mgmt-vrf', 'source-interface', 'BMC'],
    sum: '用一條和正式流量分開的路管理設備：專用的管理埠（放在獨立的 VRF）或 Console 線。正式網路壞了、設定改錯了，還是登得進去。',
    body: [
      'Console 是序列埠（預設 9600 8N1），速率設錯就是亂碼。管理埠通常在獨立的 VRF（Catalyst 的 Mgmt-vrf、Nexus 的 vrf management），所以設備自己送 Syslog、NTP、TFTP 時要指定從管理 VRF（或 source-interface）送，不然照全域的路由表走。',
      '從一台設備再連到下一台（把它當跳板）：IOS 是 ssh -l <帳號> <位址>（不問主機金鑰，直接問 Password:）或 telnet <位址>，管理埠在 Mgmt-vrf 的話要加 ssh -vrf Mgmt-vrf …、telnet … /vrf Mgmt-vrf；NX-OS 的用戶端是 OpenSSH：ssh <帳號>@<位址> vrf management（第一次連會問主機金鑰），IPv6 用 ssh6 / telnet6；FortiGate 是 execute ssh <帳號>@<位址>（不問主機金鑰）、execute ssh6、execute telnet，來源用 execute ssh-options interface | source 指定。IOS 直接寫 IPv6 的位址就好（ssh -l admin 2001:DB8::1）。連上之後打的每一行都在對方執行，exit 回到原本那一台（IOS 印 [Connection to … closed by foreign host]）。ip ssh source-interface / ip telnet source-interface 決定來源位址：對方的 ACL 與 show users 看到的就是它。',
    ],
    cmd: [{ v: 'Cisco IOS', c: ['ip route vrf Mgmt-vrf 0.0.0.0 0.0.0.0 10.0.99.1', 'logging host 10.0.99.5 vrf Mgmt-vrf', 'ip tftp source-interface GigabitEthernet0/0', 'ssh -vrf Mgmt-vrf -l netadmin 10.0.99.2', 'telnet 10.0.99.2 /vrf Mgmt-vrf', 'ip ssh source-interface GigabitEthernet0/0'] }, { v: 'NX-OS', c: ['vrf context management', ' ip route 0.0.0.0/0 10.0.99.1', 'logging server 10.0.99.5 6 use-vrf management', 'ssh admin@10.0.99.2 vrf management', 'ssh6 admin@2001:db8:99::2 vrf management'] }, { v: 'FortiOS', c: ['execute ssh admin@10.0.99.2', 'execute ssh6 admin@2001:db8:99::2', 'execute telnet 10.0.99.2', 'execute ssh-options interface port1'] }],
    see: ['vrf', 'hardening'],
  },
  {
    id: 'password-recovery', t: 'Console 的登入與密碼復原', en: 'Console line / password recovery', cat: 'ops', keys: ['密碼復原', 'password recovery', 'confreg', 'config-register', '0x2142', 'line con 0', 'exec-timeout', 'BREAK', 'flash_init', 'SWITCH_IGNORE_STARTUP_CFG'], tags: ['密碼復原', 'config-register', 'line con 0', 'exec-timeout'],
    sum: 'Console 預設不用密碼、閒置 10 分鐘自動登出；line con 0 底下設 password + login（或 login local）才會問。忘記密碼時，能碰到設備的人可以在開機時中斷開機程式，讓它這一次不讀 startup-config，進去把密碼改掉。',
    body: [
      'line con 0 的三個設定：password 加 login 是只問一組線路密碼；login local 改用 username 建的帳號（查得出是誰）；exec-timeout <分鐘> <秒> 是閒置多久自動登出，0 0 是永遠不登出（實驗室方便，正式環境不要）。登出之後畫面停在 Press RETURN to get started，按 Enter 才開始登入，進去是使用者模式 (>)，要 enable 才是特權模式。',
      '路由器的密碼復原：重新開機，在通電後 60 秒內從 Console 送出 BREAK，停在 rommon 1 >。confreg 0x2142 把 config-register 的 bit 6 打開（開機時不讀 startup-config），reset 重新開機。這一次開機是出廠的空白設定：不用密碼就能 enable。接著 copy startup-config running-config 把原本的設定合併進來（人已經在特權模式裡了），改掉 enable secret 與線路密碼，config-register 0x2102 改回正常，write memory。',
      '兩個常踩的地方：合併進來之後介面都還是 shutdown（空白設定的路由器介面預設是關的，設定檔裡不會有 no shutdown 這一行），要一個一個打開；忘了把 config-register 改回 0x2102，下次重開機又是空白的設定。show version 的最後一行看得到現在的值與下次開機的值。',
      'Catalyst 交換器是開機時按住面板上的 Mode 按鈕，停在 switch:。2960：flash_init，把設定檔改名 rename flash:config.text flash:config.old，boot；進去之後再改回來，copy flash:config.text system:running-config。9300（IOS XE）：SWITCH_IGNORE_STARTUP_CFG=1 再 boot；改完密碼之後要 no system ignore startupconfig switch all。',
    ],
    pit: ['空白開機之後先 write memory：原本的 startup-config 就被空白的設定蓋掉了。一定要先 copy startup-config running-config。', '密碼復原不需要任何密碼，只需要碰得到設備：機房與配線間的門鎖也是資安的一部分。'],
    cmd: [{ v: 'Cisco IOS（路由器）', c: ['rommon 1 > confreg 0x2142', 'rommon 2 > reset', 'Router> enable', 'Router# copy startup-config running-config', 'R1(config)# enable secret <新密碼>', 'R1(config)# config-register 0x2102', 'R1# write memory'] },
      { v: 'Catalyst 2960', c: ['switch: flash_init', 'switch: rename flash:config.text flash:config.old', 'switch: boot', 'Switch# rename flash:config.old flash:config.text', 'Switch# copy flash:config.text system:running-config'] },
      { v: 'line con 0', c: ['line con 0', ' password <密碼>', ' login', ' exec-timeout 5 0', ' logging synchronous'] }],
    see: ['oob', 'hardening', 'config-mgmt'],
  },
  {
    id: 'config-mgmt', t: '設定的存檔與備份', en: 'running-config / startup-config / backup', cat: 'ops', keys: ['running-config', 'startup-config', 'write memory', 'copy running-config', '設定備份', 'archive', 'configure replace', 'TFTP', 'commit'], tags: ['write memory', '設定備份', 'copy', 'TFTP', 'FTP', 'archive', 'archive log config', 'configure replace', '組態管理', 'Git', '版本控制', 'diff', 'commit'],
    sum: 'IOS 改的設定先在 running-config（記憶體），重開機就消失；write memory 才存進 startup-config。定期把設定備份到伺服器，改壞了可以比對、回復。',
    body: [
      'archive 可以在每次存檔時自動備份、記錄是誰改了什麼（archive log config）；configure replace 用備份整份換回來（只改有差異的部分）。Junos 則是候選設定 + commit / rollback，沒 commit 的不會生效。',
      '把設定放進 Git：每次變更都有紀錄、看得到差異（diff）、可以回到任何一個版本。',
    ],
    pit: ['改完沒存檔，停電或重開機後全部回到舊的設定。'],
    cmd: [{ v: 'Cisco IOS', c: ['copy running-config startup-config', 'copy running-config tftp://10.0.99.5/r1.cfg', 'archive', ' path flash:archive/r1-', ' write-memory', 'configure replace flash:archive/r1-3 list'] }],
    see: ['firmware', 'oob'],
  },
  {
    id: 'firmware', t: '韌體升級與 ROMMON', en: 'Firmware upgrade / ROMMON', cat: 'ops', keys: ['韌體升級', 'ROMMON', 'boot system', 'install 模式', 'packages.conf'], tags: ['韌體升級', 'boot system', 'install 模式', 'packages.conf', 'IOS XE', 'MD5'],
    sum: '升級前先確認新的映像檔放進 flash、空間夠、MD5 對；boot system 指到新的檔案（或 install 模式的 packages.conf），存檔後再重開機。',
    body: ['開機找不到可以開的映像檔，就會停在 ROMMON（rommon 1 >）：要用 Console 手動指定檔案開機，或用 TFTP 傳一個進來。升級要排在維護時段，先備份設定。'],
    cmd: [{ v: 'Cisco IOS', c: ['copy tftp://10.0.99.5/new.bin flash:', 'verify /md5 flash:new.bin', 'boot system flash:new.bin', 'write memory', 'reload'] }],
    see: ['config-mgmt', 'oob'],
  },
  {
    id: 'ha-fw', t: '防火牆 HA', en: 'Firewall high availability (FGCP)', cat: 'ops', keys: ['HA', 'FGCP', 'session-pickup', '主備'], tags: ['HA', 'FGCP', '高可用', 'session-pickup'],
    sum: '兩台防火牆組成一組：主要機處理流量、次要機同步設定待命；主要機掛了或監控的介面斷了，次要機接手（虛擬 MAC 跟著搬過去，交換器不用重新學）。',
    body: ['兩台之間要有 heartbeat 線；group 名稱、密碼、型號與韌體要一樣。開了 session-pickup，連線表也會同步，切換時既有的連線不會斷。'],
    see: ['fhrp', 'ups'],
  },
];
