# LinkUp 規劃

最後更新：2026-12-22

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 65 階段：第 64 階段查到的 18 項（下面的 (j1) – (j19)） |
| 做好的 | 第 1 – 64 階段（第 64 階段最後做的是主機的 `lsof`、`nmap` 與沒有 DHCP 時的 169.254）、主機的 DHCP 用戶端改成 dhcpcd，見 [docs/history.md](docs/history.md) |
| 等你決定 | 做 (j4)、(j7)、(j9)、(j10)、(j11)、(j12)、(j14)、(j15) 時查到的九項（第 65 階段的表，❓） |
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

### 第 65 階段：第 64 階段查到的 18 項

做 `nmap`、dhcpcd 與改 169.254 時查到、和真的不一樣的地方，你決定照建議做（2026-12-22）。照下面的順序做，每一步都附單元測試；瀏覽器端測試與文件在最後的收尾一起做。

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| nmap -d3 的 pcap stats | ❓ | 做 (j4) 時查到的（scan_engine.cc 的 ultra_scan 最後）：-d3 的時候 raw 的掃描（有開 pcap 的）結束時還會印 `pcap stats: N packets received by filter, 0 dropped by kernel.`（libnetutil 的 pcap_print_stats，N 是過濾條件收到的封包數）。遊戲現在沒有印。要不要照原始碼補上 | 很小 |
| nmap --stats-every 的 -sU 測試偶爾失敗 | ❓ | 做 (j10) 跑 npm test 時查到的（跟 (j1) 同一類）：「-sU：從程式開始每 10 秒一行 Stats」要求每一行的完成比例都比前一行大；掃描最後在等 UDP 重送的時候比例停在 99.99%（nmap 的 getCompletionFraction 最多 0.9999，真的也會連印兩行 99.99%），剛好跨過 10 秒就會連續兩行一樣。換 12 個亂數種子有 3 個不過，跟這次的修改無關。建議：測試改成「變大，或兩行都是 99.99%」（遊戲不用改） | 很小 |
| MySQL 的歡迎封包之前收到的資料 | ❓ | 做 (j7) 時查到的：MySQL（nmap-srv.js 的 mysqlSrv）也是一連上就先送歡迎封包（Initial Handshake），真的 mysqld 送完才讀用戶端的封包；遊戲裡在那之前收到的資料（例如 `shortport.ssl` 的探測）馬上就回錯誤（Got packets out of order），會比歡迎封包早到。它不是 lineSrv，不在 (j7) 裡。要不要一起改成送完歡迎封包才處理 | 很小 |
| Go 的 TLS 1.3 也只送一張 NewSessionTicket | ❓ | 準備 (j9) 時查到的：Go 的 crypto/tls（handshake_server_tls13.go 的 sendSessionTickets）TLS 1.3 交握之後只送一張；遊戲裡的 Portainer（nmap-srv.js 設了 `tickets: 1`）現在照 OpenSSL 的預設送兩張。(j9) 用另一個欄位做，不會動到它。要不要照真的改成一張（做的時候再查證） | 很小 |
| Wikipedia 的網頁與反查 | ❓ | 做 (j14) 時查到的：網際網路上加了 Wikimedia 新加坡 eqsin 的 103.102.166.224（ping 得到），但它現在 80 / 443 都沒有開（連線被拒），反查也查不到；真的是開著的網站（憑證、HTTP 的回應要再查證），反查應該是 text-lb.eqsin.wikimedia.org（還沒查證）。要不要補上 | 小 |
| show version 的開頭跟 sysDescr 不一樣 | ❓ | 做 (j11) 時查到的：show version 開頭沒有 Copyright 與 Compiled 兩行；2960-CX 的軟體名稱寫成 `C2960c405ex-UNIVERSALK9-M`、fc 都是 fc2（真的是 `C2960CX-UNIVERSALK9-M`，E8 是 fc1、E10 是 fc3；c2960c405 是 2960-C 的映像，2960-CX 的映像檔是 `c2960cx-universalk9-mz.152-7.E10.bin`）；Catalyst 9300 寫成 `X86_64_LINUX_IOSD-UNIVERSALK9-M`（真的是 `CAT9K_IOSXE`）。照 (j11) 查到的改 show version；映像檔名也改的話，關卡與測試裡的檔名都要跟著改 | 小 |
| Nexus 與 SD-WAN Edge 的 sysDescr | ❓ | 做 (j11) 時查到的：Nexus 9000 的 sysDescr 與 CDP 的版本還是一行的 `Cisco Nexus Operating System (NX-OS) Software, Version …`，Catalyst 8300（SD-WAN）是 `Cisco IOS XE Software, Version 17.09.05a`，都沒有查證過。要不要查真的字串再改 | 小 |
| Asterisk 沒有 endpoint | ❓ | 做 (j12) 時查到的：遊戲裡的 Asterisk 沒有 pjsip.conf 的 endpoint（identify、帳號），所以每個來源都回 401；認得的來源才回的 200 OK 現在用不到（它的 To tag 查到的是 Via 的 branch，程式裡還是 UUID，沒有改）。要不要讓關卡設定 endpoint（電話註冊、帶帳號密碼的 sip-methods / svwar 之類） | 中等 |
| FortiSandbox 的 MAC 位址 | ❓ | 做 (j15) 時查到的：l214 的 FortiSandbox 的 MAC 是本地管理的 `02:…`，nmap 印 `(Unknown)`；真的 FortiSandbox 1000F 的網路卡是 Fortinet 的 OUI（FortiGate 在遊戲裡是）。要不要照 FortiGate 那樣給 Fortinet 的位址 | 小 |
| (j16) nmap 執行中按鍵 | 🔨 | 做 (g3) 時查到的（nmap_tty.cc 的 keyWasPressed）：nmap 跑的時候按 v / V、d / D 調整詳細與除錯的等級，p / P 開關 --packet-trace，? 印說明，其他鍵印一次 Stats 與目前階段的 Timing（跟 --stats-every 同一段程式）。遊戲的終端機在 nmap 跑的時候按的鍵現在不會送給 nmap（只有 Ctrl+C 會停掉它）；照原始碼做 | 中等 |
| (j16a) 終端機把按鍵交給 nmap | ⬜ | nmap_tty.cc 的 tty_init / tty_getchar / tty_flush / tty_done：沒有 --noninteractive 的話 nmap 跑的時候按的鍵（字、Enter、Tab、Backspace、Esc 與方向鍵的第一個位元組）不回顯、不進輸入框，交給 nmap；接在管線裡也一樣（nmap 讀的是 /dev/tty）。一次讀一個、讀完把剩下的丟掉；最後一次讀之後才按的留在終端機，nmap 結束後 bash 讀到（打的字出現在提示字元後面、Enter 就執行） | 中等 |
| (j16b) keyWasPressed 照原始碼 | ⬜ | v / V（詳細等級，最多 10）、d / D（除錯等級）、p / P（setPacketTrace）各印一行，? 印說明，其他鍵印 Stats、呼叫的地方接著印這個階段的 Timing。改了之後馬上生效：-d3 以上也算 --packet-trace、封包的細節（LOW / MEDIUM / HIGH）、Discovered 與 -d 的訊息照當下的等級；nsock 的紀錄等級照 nmap_adjust_loglevel 只在每個階段開始（與服務偵測印 Stats 的時候）重設 | 中等 |
| (j16c) 每個階段讀鍵的時機 | ⬜ | 照每個呼叫 keyWasPressed 的地方：主機探索與連接埠掃描、traceroute 每一圈（等回應的時候按也馬上處理）；服務偵測在一個探測送出去（servicescan_write_handler；遊戲現在放在收到回應的時候，要改）與結束的時候；NSE 每 50 毫秒一圈；DNS 反查每一圈（逾時最多 0.5 秒檢查一次）；OS 偵測不讀（按的鍵留到下一個階段） | 中等 |
| (j16d) 測試與文件 | ⬜ | 單元測試（每個鍵、每個階段的時機、--noninteractive、留在終端機的字）、瀏覽器端測試、limits 的 --stats-every 那一行 | 小 |
| (j17) 還沒做的 default 腳本 | ⬜ | 做 (f5) 時查到的：除了上面列的，default 類裡還有這些腳本在遊戲裡的伺服器對得上、現在選到了只印「還沒有做」的提示：ftp-bounce（21）、smtp-ntlm-info（25、465、587）、telnet-ntlm-info（23）、rdp-ntlm-info（xrdp 的 3389）、snmp-interfaces / snmp-netstat / snmp-processes / snmp-win32-services / snmp-win32-shares / snmp-win32-software / snmp-win32-users / snmp-hh3c-logins（161/udp）、nbns-interfaces（nmbd 的 137/udp）。照腳本的原始碼做（`nmap -sC` 就會跑到），做的時候再拆成幾步 | 中等 |
| (j18) DHCP 失敗時 NetworkManager 的狀態 | ⬜ | 改 169.254 時查到的（NetworkManager 1.46 的說明文件）：DHCP 要不到位址時，遊戲的 `nmcli` 一直是 `70 (connecting (getting IP configuration))`。真的會等 `ipv4.dhcp-timeout`（預設 45 秒）逾時；`ipv4.may-fail` 預設 yes，IPv6 拿到位址的話照樣是 connected，IPv6 也沒有的話這次連線失敗、回到 `30 (disconnected)` 再自動重試（`autoconnect-retries` 預設 4 次，用完之後過一段時間才再試）。照這樣做：`nmcli` 的狀態與 journal 的訊息跟著時間變，DHCP 修好之後要等到下一次重試才拿到位址 | 中等 |
| (j19) 收尾 | ⬜ | 瀏覽器端測試、文件（features、limits、status、history）、完整的測試、commit | 中等 |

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
