// 知識庫：觀念、技術與演算法的說明（左側「知識庫」分頁）
//
// 每一則：
//   id      識別名稱（英文小寫）
//   t       標題（畫面上的名稱，也是連結的關鍵字）
//   en      英文全名（可省略）
//   cat     分類（CATS 的 id）
//   keys    文字裡出現這些字就連結到這一則（標題本身一定算）
//   tags    關卡標籤對得上這些字，就算「這一關會用到」（關鍵字本身也算）
//   sum     一句話的摘要（滑鼠移到名詞上看到的就是這一句）
//   body    說明的段落
//   steps   { t: 標題, items: [...] }：運作流程或演算法的步驟
//   fig     圖：{ type: 'fields' | 'ladder' | 'table' | 'bits', ... }（見 ui/kb.js 的 figure）
//   pit     常見的錯誤與誤解
//   cmd     [{ v: 平台, c: [指令…] }]
//   see     相關的觀念（id）
//   deep    「深入了解」：[{ h: 小標題, p?, list?, table?: { head, rows }, code?: { v, c }, note? }]。
//           內容比較長，另外放在 deep-*.js（依文章的 id），在這裡併進來
// 早期的文章只有一兩段，後來補的內容放在 enrich.js / enrich2.js（也是依文章的 id）：body、pit、cmd、see 接在原本的後面，
// steps、fig 是原本沒有才補上。新的文章請直接寫完整，不要再拆成兩個地方
import { BASICS } from './basics.js';
import { SERVICES } from './services.js';
import { SWITCHING } from './switching.js';
import { ROUTING } from './routing.js';
import { SECURITY } from './security.js';
import { WAN } from './wan.js';
import { WIRELESS } from './wireless.js';
import { IPV6 } from './ipv6.js';
import { PHYSICAL } from './physical.js';
import { OPS } from './ops.js';
import { CLOUD } from './cloud.js';
import { MORE } from './more.js';
import { ADVANCED } from './advanced.js';
import { DATACENTER } from './datacenter.js';
import { EXTRA } from './extra.js';
import { ENRICH_A } from './enrich.js';
import { ENRICH_B } from './enrich2.js';
import { buildIndex } from './match.js';
import { KB_CONTEXT } from './context.js';
import { DEEP_ROUTING } from './deep-routing.js';
import { DEEP_SWITCHING } from './deep-switching.js';
import { DEEP_WAN } from './deep-wan.js';
import { DEEP_SECURITY } from './deep-security.js';
import { DEEP_SERVICES } from './deep-services.js';

export const CATS = [
  { id: 'basics', name: '網路基礎', desc: 'IP 位址、子網路、MAC、ARP、TCP / UDP' },
  { id: 'services', name: 'IP 服務', desc: 'DHCP、DNS、NAT、NTP、Syslog、QoS' },
  { id: 'switching', name: '交換與 VLAN', desc: 'MAC 位址表、VLAN、Trunk、STP、EtherChannel' },
  { id: 'routing', name: '路由', desc: '路由表、靜態路由、OSPF、EIGRP、BGP、FHRP' },
  { id: 'security', name: '網路安全', desc: 'ACL、防火牆、L2 安全、802.1X、憑證' },
  { id: 'wan', name: 'VPN 與廣域網路', desc: 'IPsec、GRE、DMVPN、SSL-VPN、SD-WAN、MPLS' },
  { id: 'wireless', name: '無線網路', desc: '頻段與頻道、WPA2 / WPA3、漫遊、無線控制器' },
  { id: 'ipv6', name: 'IPv6', desc: '位址、SLAAC、DHCPv6、雙協定、NAT64' },
  { id: 'physical', name: '實體層與機房', desc: '線材、收發器、雙工、介面計數器、UPS' },
  { id: 'ops', name: '高可用與維運', desc: '帶外管理、設定管理、韌體、AAA、監控' },
  { id: 'cloud', name: '自動化、雲端與虛擬化', desc: 'RESTCONF、Ansible、Terraform、VPC、虛擬交換器' },
  { id: 'dc', name: '資料中心與 AI 網路', desc: 'Clos、EVPN、RoCE、PFC / ECN、GPU 叢集、400G、電力與散熱' },
];

export const CONCEPTS = [...BASICS, ...SERVICES, ...SWITCHING, ...ROUTING, ...SECURITY, ...WAN, ...WIRELESS, ...IPV6, ...PHYSICAL, ...OPS, ...CLOUD, ...MORE, ...ADVANCED, ...DATACENTER, ...EXTRA];
/** 「深入了解」的內容（文章 id → 段落） */
export const DEEP = { ...DEEP_ROUTING, ...DEEP_SWITCHING, ...DEEP_WAN, ...DEEP_SECURITY, ...DEEP_SERVICES };
for (const c of CONCEPTS) if (DEEP[c.id]) c.deep = DEEP[c.id];
/** 補充的內容（文章 id → { body, pit, cmd, see, steps, fig }） */
export const ENRICH = { ...ENRICH_A, ...ENRICH_B };
for (const c of CONCEPTS) {
  const e = ENRICH[c.id];
  if (!e) continue;
  for (const k of ['body', 'pit', 'cmd']) if (e[k]) c[k] = [...(c[k] || []), ...e[k]];
  if (e.see) c.see = [...new Set([...(c.see || []), ...e.see])];
  if (e.steps && !c.steps) c.steps = e.steps;
  if (e.fig && !c.fig) c.fig = e.fig;
}
export const CONCEPT = Object.fromEntries(CONCEPTS.map((c) => [c.id, c]));
export const KB_INDEX = buildIndex(CONCEPTS, KB_CONTEXT);
