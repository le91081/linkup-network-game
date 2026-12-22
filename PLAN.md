# LinkUp 規劃

最後更新：2026-12-22

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 66 階段：第 65 階段查到的 18 項（下面的 (k1) – (k19)） |
| 做好的 | 第 1 – 65 階段（第 65 階段是第 64 階段查到的 18 項，最後做的是 NetworkManager 要不到位址時的重試）、主機的 DHCP 用戶端改成 dhcpcd，見 [docs/history.md](docs/history.md) |
| 等你決定 | — |
| 暫時不做 | 遊戲系統的五項；dhcpcd 時查到的三項（⏸） |

## 目標與原則

讓玩家用和真實設備相同的操作（接線、圖形介面、命令列）把網路架起來、把壞掉的網路修好，學到的東西可以直接用在工作和證照考試上。

1. **貼近真實**：行為、預設值、計時器、錯誤訊息與指令語法都以真實設備為準。不得不簡化的地方要寫進 [docs/limits.md](docs/limits.md)，不能默默省略。
2. **一份設定、多種操作方式**：圖形介面、CLI、關卡的參考解法改的都是同一份設定，結果必須一致。
3. **失敗要說得出原因**：測試沒過時，要指出卡在哪一台設備、哪一層、為什麼。
4. **引擎不依賴瀏覽器**：`src/engine/` 的每一項行為都要能用 Node 測試，新功能要附測試。
5. **對照證照大綱**：關卡與題庫對應到 CCNA、Network+、Security+ 的條目，缺口要看得見。

## 這份文件的寫法

1. 「還要做的」一列一項，欄位固定是「項目｜狀態｜要做的｜份量」；大的項目先拆成好幾列再做。
2. 份量只寫相對的大小（小、中等、大），不寫時數。
3. 做完的那一列搬到 docs：功能總表（docs/status.md）、實作紀錄（docs/history.md）與對應的說明文件，不留在這裡。
4. 不在這裡的東西不做：做的時候發現要改到現有行為的，先寫成一列「❓ 等你決定」，同意了才做。
5. 空的格子寫「—」；指令與設定用 `等寬字`，表格裡的直線寫成 `\|`。

## 狀態圖例

| 標記 | 意思 |
| --- | --- |
| 🔨 | 正在做 |
| ⬜ | 排好了，還沒開始 |
| ❓ | 等你決定要不要做、怎麼做 |
| ⏸ | 暫時不做（依你的決定，之後再評估） |

## 還要做的

### 第 66 階段：第 65 階段查到的 18 項

做第 65 階段（2026-12-22 做完，見 [docs/history.md](docs/history.md)）時查到、和真的不一樣的地方，你決定照建議做（2026-12-22）。照下面的順序做，每一步都附單元測試；瀏覽器端測試與文件在最後的收尾一起做。「做 (jN) 時查到的」的 (jN) 是第 65 階段的步驟編號。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| (k2) nmap -d3 的 pcap stats | ⬜ | 做 (j4) 時查到的（scan_engine.cc 的 ultra_scan 最後）：-d3 的時候 raw 的掃描（有開 pcap 的）結束時還會印 `pcap stats: N packets received by filter, 0 dropped by kernel.`（libnetutil 的 pcap_print_stats，N 是過濾條件收到的封包數）。遊戲現在沒有印。照原始碼補上（N 照遊戲裡過濾條件收到的封包算） | 很小 |
| (k3) MySQL 送完歡迎封包才讀 | ⬜ | 做 (j7) 時查到的：MySQL（nmap-srv.js 的 mysqlSrv）也是一連上就先送歡迎封包（Initial Handshake），真的 mysqld 送完才讀用戶端的封包；遊戲裡在那之前收到的資料（例如 `shortport.ssl` 的探測）馬上就回錯誤（Got packets out of order），會比歡迎封包早到。它不是 lineSrv，不在 (j7) 裡。改成送完歡迎封包才處理收到的資料（跟 (j7) 的 lineSrv 一樣） | 很小 |
| (k4) Go 的 TLS 1.3 只送一張 NewSessionTicket | ⬜ | 準備 (j9) 時查到的：Go 的 crypto/tls（handshake_server_tls13.go 的 sendSessionTickets）TLS 1.3 交握之後只送一張；遊戲裡的 Portainer（nmap-srv.js 設了 `tickets: 1`）現在照 OpenSSL 的預設送兩張。(j9) 用另一個欄位做，不會動到它。查證 Go 的原始碼之後照真的改成一張 | 很小 |
| (k5) vsftpd 在 EPSV ALL 之後的 PASV | ⬜ | 做 (j17a) 時查到的（vsftpd 的 postlogin.c）：EPSV ALL 之後 PASV 與 PORT 都走到最後的 550 Permission denied.（條件有 !p_sess->epsv_all）。(j17a) 照這個做了 PORT；nmap 的 vsftpd 模型（ui/nmap-srv.js）的 PASV 在 EPSV ALL 之後還是照樣給埠。nmap 的 vsftpd 模型的 PASV 在 EPSV ALL 之後也回 `550 Permission denied.`（終端機 ftp 連的 vsftpd 一起確認） | 小 |
| (k6) Postfix 對非 SMTP 指令的回應 | ⬜ | 做 (j17b) 時查到的（Postfix 3.8 的 smtpd.c 的 smtpd_proto）：收到像 HTTP 標頭的行或 smtpd_forbidden_commands 裡的指令（CONNECT、GET、POST）回 `221 2.7.0 Error: I can break rules, too. Goodbye.` 就關掉，不算錯誤次數；遊戲的 Postfix 模型回的是 `421 4.7.0 <主機名稱> Error: I can break rules, too. Goodbye.`。照原始碼改（221、不算錯誤次數） | 小 |
| (k7) Postfix 錯太多次的時機 | ⬜ | 做 (j17b) 時查到的（Postfix 3.8 的 smtpd.c 的 smtpd_proto）：錯誤次數在讀下一個指令之前檢查，第 20 次錯的那個指令照常回它的錯誤（502、503、501…），接著馬上送 `421 4.7.0 <主機名稱> Error: too many errors` 關掉；遊戲的 Postfix 模型只在不認得的指令檢查，第 20 次的回應直接換成 421（STARTTLS 的 501 / 554、AUTH 的 503 有算次數，但不會在那一次就送 421）。照原始碼改：每一種錯誤都算次數，讀下一個指令之前檢查 | 小 |
| (k8) FortiSandbox 的 MAC 位址 | ⬜ | 做 (j15) 時查到的：l214 的 FortiSandbox 的 MAC 是本地管理的 `02:…`，nmap 印 `(Unknown)`；真的 FortiSandbox 1000F 的網路卡是 Fortinet 的 OUI（FortiGate 在遊戲裡是）。照 FortiGate 那樣給 Fortinet 的 OUI（查證 1000F 用的是哪一個） | 小 |
| (k9) Asterisk 的 endpoint | ⬜ | 做 (j12) 時查到的：遊戲裡的 Asterisk 沒有 pjsip.conf 的 endpoint（identify、帳號），所以每個來源都回 401；認得的來源才回的 200 OK 現在用不到（它的 To tag 查到的是 Via 的 branch，程式裡還是 UUID，沒有改）。先查 Asterisk 的 res_pjsip（identify、auth、registrar）再做：關卡設定 endpoint，認得的來源回 200 OK（To tag 照真的），電話註冊、帶帳號密碼的 sip-methods / svwar 之類 | 中等 |
| (k10) show version 的開頭與映像名稱 | ⬜ | 做 (j11) 時查到的：show version 開頭沒有 Copyright 與 Compiled 兩行；2960-CX 的軟體名稱寫成 `C2960c405ex-UNIVERSALK9-M`、fc 都是 fc2（真的是 `C2960CX-UNIVERSALK9-M`，E8 是 fc1、E10 是 fc3；c2960c405 是 2960-C 的映像，2960-CX 的映像檔是 `c2960cx-universalk9-mz.152-7.E10.bin`）；Catalyst 9300 寫成 `X86_64_LINUX_IOSD-UNIVERSALK9-M`（真的是 `CAT9K_IOSXE`）。照 (j11) 查到的改 show version（Copyright 與 Compiled 兩行、軟體名稱、fc 號碼）；映像檔名也改，關卡與測試裡的檔名跟著改 | 小 |
| (k11) Nexus 與 SD-WAN Edge 的 sysDescr | ⬜ | 做 (j11) 時查到的：Nexus 9000 的 sysDescr 與 CDP 的版本還是一行的 `Cisco Nexus Operating System (NX-OS) Software, Version …`，Catalyst 8300（SD-WAN）是 `Cisco IOS XE Software, Version 17.09.05a`，都沒有查證過。查真的字串再改（sysDescr 與 CDP 的版本） | 小 |
| (k12) SNMP 的介面表加上虛擬介面 | ⬜ | 做 (j17d) 時查到的（Catalyst 9300、IOS XE 16.6.2 的 snmpwalk）：真的 IOS 的 ifTable 有 SVI（Vlan1、Vlan228…）、Loopback、Null0 等，ipAddrTable 裡的位址常常就在 SVI 上（那台交換器只有 Vlan228 一列）；遊戲的代理的 ifTable 只有實體埠，所以 SVI、Loopback、子介面、Tunnel、Port-channel 的位址都不在 ipAddrTable 裡（snmp-interfaces 也看不到）。把虛擬介面加進 ifTable（ifIndex 照各廠商的編法、ifType 照 IANA：propVirtual 53、softwareLoopback 24、tunnel 131、ieee8023adLag 161、l2vlan 135…），它們的位址進 ipAddrTable，snmp-interfaces 也看得到 | 中等 |
| (k13) SNMP 的 IP-MIB 其他物件 | ⬜ | 做 (j17d) 時查到的（同一份 snmpwalk）：ip 群組除了 ipAddrTable 還有 ipForwarding（那台交換器是 2，沒開路由）、ipDefaultTTL（255）、ipReasmTimeout（30）與 ipRouteTable / ipNetToMediaTable 等；遊戲的代理只有 ipAddrTable，`snmpwalk ip` 只看得到這張表。照各廠商補上（值先查證） | 中等 |
| (k14) Wikipedia 的網頁與反查 | ⬜ | 做 (j14) 時查到的：網際網路上加了 Wikimedia 新加坡 eqsin 的 103.102.166.224（ping 得到），但它現在 80 / 443 都沒有開（連線被拒），反查也查不到；真的是開著的網站（憑證、HTTP 的回應要再查證），反查應該是 text-lb.eqsin.wikimedia.org（還沒查證）。查證之後補上：80 / 443 開著（憑證與 HTTP 的回應照真的）、反查 | 小 |
| (k15) `dig` 的輸出補齊 | ⬜ | 做 (j19) 在瀏覽器上試 `dig www.wikipedia.org` 時查到的（BIND 9.18 的 dig.c）：真的 dig 最後一行一定是 `;; MSG SIZE  rcvd: <位元組>`，遊戲沒有；flags 那一行寫 `ADDITIONAL: 1`（EDNS 的 OPT），但沒有印 `;; OPT PSEUDOSECTION:` 與 `; EDNS: version: 0, flags:; udp: …`；NXDOMAIN 沒有 AUTHORITY 的 SOA；`;; WHEN:` 的日期照 ctime 寫成 `Jan  5`，9.18 是 strftime 的 `%d`（`Jan 05`，要查證）。照 9.18 補齊（訊息大小照遊戲組的封包算） | 小 |
| (k16) `nmcli device` 的排列順序 | ⬜ | 做 (j18) 時想到的（還要查證 nmcli 的 devices.c）：nmcli 的裝置清單好像是照狀態排（connected 在前面），網卡要不到位址的時候 `lo` 應該排在 `eth0` 前面；遊戲一律網卡在前、`lo` 最後。查證 nmcli 的原始碼之後照真的排（查到遊戲已經對了就只記下來） | 小 |
| (k17) nmcli 的連線名稱 | ⬜ | 做 (j18) 時查到的：Ubuntu 24.04 用 netplan 設定的網卡，NetworkManager 的連線叫 `netplan-eth0`（journal 裡已經是這個名稱），遊戲的 `nmcli connection show`、`nmcli device` 的 CONNECTION 與 `nmcli connection up` 用的是 `eth0`。連線名稱改成 `netplan-eth0`（`eth0` 照樣認得、說明提醒）；UUID 跟 journal 用同一個 | 小 |
| (k18) `nmcli connection up` 等連好才回來 | ⬜ | 做 (j18) 時查到的：真的 `nmcli connection up` 會等到這一次啟用完成（預設 `--wait` 90 秒）才印 `Connection successfully activated`；DHCP 要不到的話逾時之後印 `Error: Connection activation failed: …` 的錯誤（確切的字與結束狀態要查證）。遊戲一律馬上印成功。先查證錯誤訊息與結束狀態，再照真的等（模擬時鐘），Ctrl+C 中斷 | 中等 |
| (k19) 收尾 | ⬜ | 瀏覽器端測試、文件（features、cli、limits、status、history）、完整的測試、commit | 中等 |

### 關卡

目前沒有規劃中的關卡。要加新關卡時，引擎得先有對應的功能；怎麼加、編號的規則見 [docs/development.md](docs/development.md)。

### 暫時不做

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| 遊戲系統 | ⏸ | 成就；預算與採購（依需求挑設備，有成本限制）；帳號與雲端存檔；多人（協作，或紅隊藍隊對抗）；關卡編輯器補齊（學習卡、已知資訊、設定檢查目標） | — |
| 歸還之後 NetworkManager 不會再要位址 | ⏸ | 做 dhcpcd 時查到的（以前的 `dhclient -r` 就這樣）：`sudo dhcpcd -k` 歸還之後，`sudo nmcli connection up eth0`、拔掉再接上網路線、重新開機都不會讓這台再要位址（網卡上記著「已經歸還」，只有再跑一次 dhcpcd 才清掉）；真的 NetworkManager 重新啟用連線或開機時會自己再要。你決定先不做（2026-12-21） | 小 |
| dhcpcd 第二次執行先試舊租約 | ⏸ | 做 dhcpcd 時查到的：真的 dhcpcd 把租約存在 `/var/lib/dhcpcd/eth0.lease`，下次執行（重新開機之後也一樣）先用舊租約 INIT-REBOOT：印 `rebinding lease of …`，沒有 `soliciting` 與 `offered`；模擬現在每次都從 DISCOVER 開始（寫在 limits.md）。你決定先不做（2026-12-21） | 小 |
| 自由模式的關卡名稱偶爾沒存到 | ⏸ | 做 dhcpcd 時查到的：完整的瀏覽器端測試（2026-12-19）裡，自由模式那一個測試（e2e/modes.spec.mjs，填了關卡名稱按 Tab）有一次重跑才過：名稱沒存到，一直顯示「還不能做成關卡」；單獨重跑 6 次都過。猜是任務面板剛好重新繪製，把正在打字的輸入框換掉了（還沒查證；如果是，真的玩家打到一半也會被清掉）。你決定先不做（2026-12-21） | 小 |

範圍的調整（2026-11-22）：遊戲系統還沒做完的項目暫時不做；手機與平板、多語系、無障礙、淺色主題不在規劃內。
