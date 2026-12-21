# LinkUp 規劃

最後更新：2026-12-21

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 64 階段（模擬更接近真的設備）：沒有 DHCP 時的 169.254 照 Ubuntu 改（下面的 (i1) – (i4)） |
| 做好的 | 第 1 – 63 階段；第 64 階段做好的部分（主機的 `lsof`，`nmap` 的掃描、-sV、-O、--traceroute 與 (f1) – (f4c) 的腳本、(f4d) STARTTLS 的用戶端、伺服器與腳本）、主機的 DHCP 用戶端改成 dhcpcd見 [docs/history.md](docs/history.md) |
| 等你決定 | 做 (f4d1)、(f4d2)、(f5)、(g2)、(g3) 與收尾時查到的十七項（第 64 階段的表，❓） |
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

### 主機的 DHCP 用戶端

改成 dhcpcd 10.0.6 的 (h1) – (h4) 做好了（[docs/history.md](docs/history.md)）；下面是做的時候查到、你決定要改的。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| 沒有 DHCP 時的 169.254 | 🔨 | 你決定照 Ubuntu 改（2026-12-21）：DHCP 失敗的主機現在自己用 169.254（APIPA，Windows 的作法，`sim.js`）。查證（2026-12-22）：Ubuntu 24.04 的 NetworkManager 1.46.0，nm-device.c 的 _prop_get_ipv4_link_local：`ipv4.link-local` 預設是 default，沒有全域設定就當 auto，auto 只有 `ipv4.method` 是 link-local 才打開；DHCP（method auto）要不到位址時網卡上沒有 169.254（Ubuntu Server 的 netplan 預設 link-local 也只有 IPv6）。所以照下面四步改 | 中等 |
| (i1) 引擎 | ⬜ | DHCP 失敗的網卡不再自己設 169.254：沒有 IPv4 位址，原因照樣記著；用到 APIPA 的地方跟著改（轉送失敗的說明、場景的顏色與標籤、設定頁、匯出的文件、Catalyst Center 的統計、挑主要介面） | 中等 |
| (i2) 終端機 | ⬜ | `ip addr`、`ip route`（沒有 169.254.0.0/16）、`nmcli` 與提示照沒有位址改；手動跑 `dhcpcd` 照樣用 IPv4LL（dhcpcd 預設會） | 小 |
| (i3) 內容 | ⬜ | 1-3 的新觀念卡、知識庫的 APIPA（Windows、macOS 會；Ubuntu 的 NetworkManager 預設不會）與其他講到 169.254 的地方、題庫、證照對照表的文字 | 小 |
| (i4) 測試與文件 | ⬜ | 單元測試、瀏覽器端測試（照新的行為改舊的）、features / limits / status / history、完整的測試、commit | 中等 |

### 第 64 階段：主機的終端機

`nmap` 照 Ubuntu 24.04 的 nmap 7.94（7.94+git20230807）的原始碼。照下面的順序做，每一步都附單元測試；瀏覽器端測試與文件在最後的收尾一起做。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| NSE 的 SSL 連線失敗時少一行 | ❓ | 做 (f4d1) 時查到的：SSL 交握失敗時，nsock 的 handle_connect_result 會印 OpenSSL 的錯誤（例如 `EID 57 error:0A00010B:SSL routines::wrong version number`，`-d2` 或 `--packet-trace` 看得到）。遊戲的 `-sV` 有印，NSE 的 `socket:connect(…, "ssl")` 沒有印（這次新做的 `reconnect_ssl` 有印）。要不要補上 | 小 |
| sslcert 自己交握失敗時多一行 | ❓ | 做 (f4d1) 時查到的：getCertificate 的最後一步（自己送 ClientHello）失敗時，遊戲多印一行 handshake_cert 的錯誤（`-d` 的 `Server did not handshake`）；sslcert.lua 沒有印這一行（handshake_cert 自己的 `no record: …` 照樣要印）。要不要拿掉 | 小 |
| 先打招呼的伺服器先回答了 | ❓ | 做 (f4d1) 時查到的：Postfix、vsftpd 這類一連上就送歡迎訊息的伺服器（nmap-srv.js 的 lineSrv），用戶端一連上就送資料的話（`shortport.ssl` 的探測就是這樣），回應（Postfix 的 `502`）比 `220` 早到；真的程式是送完歡迎訊息才讀指令。要不要改成歡迎訊息送出去之前收到的資料等送完再處理 | 小 |
| 網際網路上的郵件伺服器的 STARTTLS | ❓ | 做 (f4d2) 時查到的：網際網路上的郵件主機的 EHLO 也列了 STARTTLS，但遊戲沒有給它們憑證，STARTTLS 現在回 `502 5.5.2 Error: command not recognized`。建議跟網際網路上的網站一樣給公開 CA 簽的憑證（名稱是 MX 的名稱），TLS 照 Postfix 的設定 | 小 |
| IOS XE 的網頁沒有 X25519 | ❓ | 做 (f4d2) 時查到的：遊戲裡 IOS XE 網頁的 TLS 群組只有 secp256r1；nmap（OpenSSL 3.0）只送 X25519 的 key_share，真的會多一趟 HelloRetryRequest，遊戲的 nsock 交握現在沒有。要不要照 (f4d2a) 的作法一起改 | 小 |
| Postfix 的 TLS 1.3 只送一張 NewSessionTicket | ❓ | 做 (f4d2) 時查到的：Postfix 的 tls_server.c 呼叫 `SSL_CTX_set_num_tickets(ctx, 1)`，TLS 1.3 交握之後只送一張 NewSessionTicket；遊戲的 465 與 STARTTLS 之後現在都送兩張（OpenSSL 的預設）。要不要照真的改 | 小 |
| FortiSandbox 的 514 回的是 FTP 的歡迎訊息 | ❓ | 做 (f5) 時查到的：l214 的 FortiSandbox 在 514 埠（OFTP，FortiGate 送檔案來分析）的模型是開源的 oftpd（只給 anonymous 的 FTP 伺服器）的歡迎訊息 `220 Service ready for new user.`，`-sV` 認成 ftp、ftp-anon 與 ftp-syst 也會跑。Fortinet 的 OFTP 程式也叫 oftpd，但協定是自己的、走 TLS，看起來是把兩個搞混了。建議先查證真的 FortiSandbox 的 514 回什麼再改 | 小到中等 |
| 終端機的 ftp 連的 vsftpd 有三處跟原始碼不一樣 | ❓ | 做 (f5a1)、(f5a2) 時查到的（engine/hostftp.js，主機的 ftp 用戶端連的 vsftpd）：一、登入之後 FEAT 列了 ` UTF8`；Debian / Ubuntu 的 0007-utf8 修補讓 UTF8 只有在 utf8_filesystem=YES 時才列，Ubuntu 預設的設定沒有開，真的 FEAT 是 EPRT、EPSV、MDTM、PASV、REST STREAM、SIZE、TVFS。二、EPSV 的回應是 `229 Entering Extended Passive Mode (\|\|\|埠\|).`，postlogin.c 寫的是 `(\|\|\|埠\|)` 後面沒有句點（PASV 的 227 才有）。三、被動模式的埠在 1024–65535 之間挑，tunables.c 的 pasv_min_port 預設是 5001，真的是 5001–65535。tnftp 不印這些，只有封包擷取與 ftp -d 看得到。建議三個都照原始碼改（nmap 的模型已經是照原始碼的） | 小 |
| (f5) 的「等」還有哪些 | ❓ | 做 (f5) 時查到的：除了上面列的，default 類裡還有這些腳本在遊戲裡的伺服器對得上、現在選到了只印「還沒有做」的提示：ftp-bounce（21）、smtp-ntlm-info（25、465、587）、telnet-ntlm-info（23）、rdp-ntlm-info（xrdp 的 3389）、snmp-interfaces / snmp-netstat / snmp-processes / snmp-win32-services / snmp-win32-shares / snmp-win32-software / snmp-win32-users / snmp-hh3c-logins（161/udp）、nbns-interfaces（nmbd 的 137/udp）。要不要一起做（`nmap -sC` 就會跑到）？ | 中等 |
| 網際網路的 DNS 沒有 www.wikipedia.org | ❓ | 做 (f5d) 時查到的：dns-recursion 問的是 www.wikipedia.org 的 A，遊戲的網際網路只認得少數幾個名稱（www.example.com 這些），公共 DNS 與轉送的伺服器都回 NXDOMAIN，腳本就不會說「Recursion appears to be enabled」（真的 8.8.8.8、會遞迴的公司 DNS 都會說）。建議：網際網路的 DNS 加上 www.wikipedia.org（CNAME dyna.wikimedia.org 與台灣拿到的 A 位址，做的時候再查證）；這也會讓終端機的 `dig`、`ping www.wikipedia.org` 查得到 | 小 |
| Asterisk 回陌生來源的 OPTIONS 是 401 | ❓ | 做 (f5g) 時查到的（Asterisk 20 的 res_pjsip 原始碼）：認不出是哪個 endpoint 的要求（來源 IP 沒有 identify、From 的使用者不是 endpoint 的名稱，nmap 的 -sV 探測與 sip-methods 都是）交給 artificial endpoint，一律要驗證，回 `401 Unauthorized`（`WWW-Authenticate: Digest realm="asterisk",nonce="<時間>/<md5>",opaque="<16 個十六進位>",algorithm=MD5,qop="auth"`，沒有 Allow），不是遊戲現在回的 200 OK；200 OK 的 Accept-Encoding 也該是 `identity`（遊戲是 `text/plain`）。建議照真的改（engine/udpsrv.js 的 pjsipOptions，UDP 與 TCP 共用）：401 有沒有帶 `Server: Asterisk PBX <版本>`、nmap-service-probes 對它的那一行，做的時候再查證。改了以後 sip-methods 只會把埠改成 open、沒有輸出；-sV 的 SIPOptions 探測看到的回應也跟著換 | 小 |
| IOS 的 sysDescr 只有一行 | ❓ | 做 (f5h) 時查到的：遊戲裡 IOS / IOS XE 的 sysDescr（engine/disc.js 的 versionOf，CDP 的軟體版本也是這一串）只有一行（例如 `Cisco IOS XE Software, Version 17.9.5a`）；真的是 show version 開頭那四行，用 \r\n 接起來（`Cisco IOS Software [Cupertino], ... Version 17.9.5a, RELEASE SOFTWARE (fc1)`、`Technical Support: http://www.cisco.com/techsupport`、`Copyright (c) 1986-2024 by Cisco Systems, Inc.`、`Compiled ...`）。建議照真的改：snmpget、snmp-sysdescr、show cdp neighbors detail 的 Version 都會跟著變；每個型號的字串做的時候再查證 | 小 |
| ssl-date 的測試偶爾失敗 | ❓ | 做 (f5g) 時遇到的：整套 npm test 有一次「ssl-date：沒對時的 2960-CX 是 1993 年…」失敗，再跑一次就過，單獨跑那一段也都過。建議查出是哪裡的亂數或時間讓兩次取樣的結果不一樣，把測試改成不靠運氣（不改遊戲的行為） | 小 |
| nmap 重送與計時 ping 的來源埠 | ❓ | 做 (g2) 時查到的（7.94 的 scan_engine_raw.cc）：sport_encode 是 base_port 加上 tryno_t 的 opaque（最低位是「這是計時用的 ping」、上面 7 位是第幾次重送或 ping 的序號；序號從 2 開始、到 127 繞回 0），所以第 n 次重送的來源埠是 base + 2n、計時用的 ping 是 base + 2×序號 + 1，TCP 的序號（seq32_encode）也從同一個值算。遊戲的 -sS / -sA / -sU 現在是 base + n，計時用的 ping 跟第一次送的一樣。-sF / -sN / -sX 照真的做；建議 -sS / -sA / -sU 也改成一樣（-sS 的序號也改成 seq32_encode） | 小 |
| nmap -d 少印的兩種掃描統計 | ❓ | 做 (g3) 時查到的（scan_engine.cc）：-d 的時候每一次 ultra_scan（ARP、Ping、各種連接埠掃描）結束都印一行 `Overall sending rates: … packets / s, … bytes / s.`；-d3 的時候每一圈印 `**TIMING STATS**` 與整組的 cwnd、ssthresh、逾時（-d4 每台主機一行）。遊戲現在都沒有印；(g3a) 已經有 RateMeter，前者只要再印一行 | 小 |
| nmap 執行中按鍵 | ❓ | 做 (g3) 時查到的（nmap_tty.cc 的 keyWasPressed）：nmap 跑的時候按 v / V、d / D 調整詳細與除錯的等級，p / P 開關 --packet-trace，? 印說明，其他鍵印一次 Stats 與目前階段的 Timing（跟 --stats-every 同一段程式）。遊戲的終端機在 nmap 跑的時候按的鍵現在不會送給 nmap（只有 Ctrl+C 會停掉它） | 中等 |
| nmap -6 的預設主機探索 | ❓ | 做收尾時查到的（nmap.cc 的 validate_scan_lists）：root 沒指定 -P 的時候，IPv6 的預設探測是 DEFAULT_IPV6_PING_TYPES（沒有 ICMP Timestamp）。遊戲不管 -6 都用 IPv4 的那一組，所以 `sudo nmap -6 ::1` 先印 `ICMP Timestamp and Address Mask pings are only valid for IPv4.` 結束（真的 nmap 不會有這一行；遊戲應該印「還沒有做 -6」的提示）。要不要改：預設照 -6 挑那一組 | 很小 |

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
