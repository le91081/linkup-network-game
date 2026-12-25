# LinkUp 規劃

最後更新：2026-12-25

這份文件只寫還要做的事：正在做的、排好要做的、等你決定的、暫時不做的。做好的功能在 [docs/status.md](docs/status.md)（功能總表），每個階段做了什麼在 [docs/history.md](docs/history.md)（實作紀錄），行為細節、指令與簡化的地方在 [docs/](docs/) 的其他文件。
開始做一項、做完一步、加新的項目時，都先更新這裡。

## 現況

| 項目 | 現況 |
| --- | --- |
| 正在做 | 第 71 階段：常用的指令（f1），做完再測試與 commit |
| 做好的 | 第 1 – 70 階段（第 70 階段是再檢查一次之後的建議：七個新關卡、進階的故障演練、複選題、搜尋內文）、主機的 DHCP 用戶端改成 dhcpcd、自由模式的關卡名稱偶爾沒存到、新增目標之後任務面板的分頁列不見了、歸還之後的 NetworkManager 與 dhcpcd 的舊租約、逐關檢查模擬有沒有錯、照真機改的 10 項、再檢查一次查到的 9 個錯，見 [docs/history.md](docs/history.md) |
| 等你決定 | (q1) Port-channel 有一個成員的設定不一樣時，要不要照真的 Catalyst 只停用那一個 |
| 暫時不做 | 遊戲系統的五項（⏸） |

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
4. 不在這裡的東西不做。做的時候查到的分兩種：遊戲自己的 bug（畫面壞掉、按了沒反應、資料沒存到）先在這裡寫一列再直接修，不用問；和真實設備不一樣、要改到現有行為的，寫成一列「❓ 等你決定」，同意了才做，而且只有會影響關卡、或玩家常用的指令的差異才寫，玩家幾乎不會注意到的輸出細節不寫也不做。
5. 空的格子寫「—」；指令與設定用 `等寬字`，表格裡的直線寫成 `\|`。

## 狀態圖例

| 標記 | 意思 |
| --- | --- |
| 🔨 | 正在做 |
| ⬜ | 排好了，還沒開始 |
| ❓ | 等你決定要不要做、怎麼做 |
| ⏸ | 暫時不做（依你的決定，之後再評估） |

## 還要做的

### 第 71 階段：常用的指令

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| (q1) Port-channel 有一個成員的設定不一樣 | ❓ 要你決定 | 真的 Catalyst 只停用那一個成員，其他的照常；遊戲現在把整組都停用。會影響 EtherChannel 的關卡與故障演練 | 小 |
| (f1) Catalyst 與路由器 | 🔨 正在做 | `show vlan`、`show vlan id 10`、`show mac address-table dynamic`、`show authentication sessions`、`show lacp neighbor`；`show ip dhcp pool`、`show ip cef`、`show line`、`show privilege`、`clear line`。冷門的（`show platform`、`show dtp interface`）不做 | 中等 |
| (f2) Nexus 的查看指令 | 🔨 正在做 | `show vlan`、`show feature`、`show bgp ipv4 unicast summary`、`show running-config diff`、`bgp`、`ospf`、`show logging last 20`、`show module`、`show ip ospf neighbors`、`show hsrp brief`、`clear ip arp` | 中等 |
| (f3) Nexus 的 OSPF 寫法 | 🔨 正在做 | 知識庫教的 `ip router ospf 1 area 0` 在遊戲裡打不進去：介面底下的 `ip router ospf` 與 `ip ospf passive-interface`、running-config 照 NX-OS 印 | 小 |

### 關卡

目前沒有規劃中的關卡。要加新關卡時，引擎得先有對應的功能；怎麼加、編號的規則見 [docs/development.md](docs/development.md)。

### 暫時不做

| 項目 | 狀態 | 要做的 | 份量 |
| --- | --- | --- | --- |
| 遊戲系統 | ⏸ | 成就；預算與採購（依需求挑設備，有成本限制）；帳號與雲端存檔；多人（協作，或紅隊藍隊對抗）；關卡編輯器補齊（學習卡、已知資訊、設定檢查目標） | — |

範圍的調整（2026-11-22）：遊戲系統還沒做完的項目暫時不做；手機與平板、多語系、無障礙、淺色主題不在規劃內。
