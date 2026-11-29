// 前向錯誤更正 (FEC)：25G 以上的線路在訊號裡加上多餘的位元，收端靠它把傳輸中的錯誤修掉。
// 兩端要用同一種 FEC，不然連線建立不起來（燈不亮）。
//
// 設定：
//   Nexus 的埠：交換埠在 d.sw.ports[埠].fec、routed 的介面在 iface.fec
//     = 'auto'（預設）| 'rs-fec' | 'fc-fec' | 'rs-ieee' | 'rs-cons16' | 'off'（NX-OS 的 fec 指令）
//   主機的網路卡：iface.fec = 'auto'（預設）| 'rs' | 'baser' | 'off'（ethtool --set-fec <網路卡> encoding …）
//
// 實際用哪一種：
//   400G（每一條通道是 PAM4）：一定是 RS-FEC（RS(544,514)，俗稱 KP4），沒有它根本收不到，關不掉
//   100G：RS-FEC（RS(528,514)，IEEE 802.3 Clause 91）
//   25G / 50G：auto 是 FC-FEC（BASE-R，Clause 74）；也可以用 RS-FEC（Clause 108）—— 比較強，延遲多一點
//   10G 以下：沒有 FEC
// 這個模擬把 FEC 分成三個家族比對：rs（各種 RS-FEC）、fc（FC-FEC / BASE-R）、off。同一個家族就當作相容。

/** NX-OS 的寫法 → 家族 */
export const FEC_NX = { auto: 'auto', 'rs-fec': 'rs', 'fc-fec': 'fc', 'rs-ieee': 'rs', 'rs-cons16': 'rs', off: 'off' };
/** ethtool 的寫法 → 家族 */
export const FEC_HOST = { auto: 'auto', rs: 'rs', baser: 'fc', off: 'off' };
export const FEC_NAME = { rs: 'RS-FEC', fc: 'FC-FEC', off: '關閉' };
/** 這個速率預設（auto）用哪一種 */
export const fecDefault = (speed) => (speed >= 100000 ? 'rs' : speed >= 25000 ? 'fc' : 'off');
/** 這個速率有沒有 FEC 可言 */
export const fecApplies = (speed) => speed >= 25000;

const isSwitchPort = (d, pid) => !!(d.sw && d.sw.ports && d.sw.ports[pid]);
/** 這個埠上寫的設定（原本的字，沒設就是 'auto'） */
export function fecAdmin(d, pid) {
  if (isSwitchPort(d, pid) && d.sw.ports[pid].fec) return d.sw.ports[pid].fec;
  const i = (d.ifaces || []).find((x) => x.bind && x.bind.t === 'port' && x.bind.port === pid);
  return (i && i.fec) || 'auto';
}
/** 把設定寫到這個埠上（交換埠或介面）；'auto' 就是拿掉 */
export function fecSet(d, pid, v) {
  const tgt = isSwitchPort(d, pid) ? d.sw.ports[pid] : (d.ifaces || []).find((x) => x.bind && x.bind.t === 'port' && x.bind.port === pid);
  if (!tgt) return false;
  if (!v || v === 'auto') delete tgt.fec; else tgt.fec = v;
  return true;
}
/** 這一端實際用的 FEC 家族：'rs' | 'fc' | 'off' */
export function fecOper(d, pid, speed) {
  if (!fecApplies(speed)) return 'off';
  if (speed >= 400000) return 'rs'; // PAM4：RS-FEC 是訊號的一部分，設定成別的也沒有用
  const a = fecAdmin(d, pid), fam = d.sw || d.routing ? FEC_NX[a] : FEC_HOST[a];
  return !fam || fam === 'auto' ? fecDefault(speed) : fam;
}
/** 兩端的 FEC 對不對得上：對得上回傳 null，否則是連線建立不起來的原因 */
export function fecMismatch(A, pa, B, pb, speed) {
  if (!fecApplies(speed)) return null;
  const fa = fecOper(A, pa, speed), fb = fecOper(B, pb, speed);
  if (fa === fb) return null;
  const how = (d, pid, f) => `${d.name} 的 ${pid} 是 ${FEC_NAME[f]}${fecAdmin(d, pid) === 'auto' ? '（auto）' : `（設定成 ${fecAdmin(d, pid)}）`}`;
  return `兩端的 FEC 不一致：${how(A, pa, fa)}，${how(B, pb, fb)}。收端用自己的方式解不開對方的編碼，連線建立不起來`;
}
