// 業者的 DDoS 防護服務（在「業者與網際網路」那一台上）：Flowspec 規則與清洗中心
//
// inet.ddos = { flowspec: [{ id, dst: '192.0.2.20/32', proto: 'udp' | 'tcp' | 'icmp' | '', sport, dport, rate }], scrub: { on, prefix } }
// - Flowspec（RFC 8955）：客戶告訴業者「這種流量在你的邊界就處理掉」：比對目的位址、協定、來源 / 目的埠，
//   rate 0 是丟棄（traffic-rate 0），大於 0 是限速（Mbps）。業者只接受目的位址在客戶自己發布的網段裡的規則（否則誰都能叫業者丟別人的流量）。
//   比對得到的封包不分好壞一律處理：規則寫太寬（整個 /24 的 UDP 來源埠 53）連自己正常的 DNS 回應都會被丟。
// - 清洗中心（scrubbing）：被打的網段的流量先繞進業者的清洗中心，攻擊（反射放大、SYN flood）被濾掉，乾淨的流量再送回來。
//   分得出好壞，可是要另外付費，而且流量多繞一段（延遲變長）。
import { parseIp, parseCidr, sameNet, fmtIp } from './ip.js';

export const FS_PROTOS = ['', 'udp', 'tcp', 'icmp'];
/** 一條 Flowspec 規則的目的網段：{ net, bits } 或 null */
export const fsNet = (r) => parseCidr(String(r.dst || ''));
/** 客戶在 BGP 發布給業者的網段（不含黑洞的 /32） */
export const customerNets = (inet) => ((inet.rt && inet.rt.routes) || []).filter((r) => r.type === 'B' && !r.rtbh && r.via != null);
/** 這條規則業者收不收：目的位址要在客戶自己發布的網段裡 */
export function fsValid(inet, r) {
  const n = fsNet(r);
  if (!n) return `目的位址「${r.dst}」的格式不對（例如 192.0.2.20/32）`;
  const own = customerNets(inet).find((c) => n.bits >= c.bits && sameNet(n.net, c.net, c.bits));
  return own ? null : `${r.dst} 不在你用 BGP 發布的網段裡：業者只接受目的位址是你自己的 Flowspec 規則`;
}
const portOk = (want, got) => want == null || want === '' || +want === +got;
/** 這個封包符合哪一條（有效的）Flowspec 規則 */
export function fsMatch(inet, pkt) {
  for (const r of ((inet.inet.ddos || {}).flowspec || [])) {
    if (r.on === false || fsValid(inet, r)) continue;
    const n = fsNet(r);
    if (!sameNet(pkt.dst, n.net, n.bits)) continue;
    if (r.proto && r.proto !== pkt.proto) continue;
    if (!portOk(r.sport, pkt.sport) || !portOk(r.dport, pkt.dport)) continue;
    return r;
  }
  return null;
}
export const fsText = (r) => `${r.dst}${r.proto ? ' ' + r.proto.toUpperCase() : ''}${r.sport ? ` 來源埠 ${r.sport}` : ''}${r.dport ? ` 目的埠 ${r.dport}` : ''} → ${+r.rate > 0 ? `限速 ${r.rate} Mbps` : '丟棄'}`;
/** 清洗中心有沒有在處理這個位址 */
export function scrubbing(inet, ip) {
  const sc = (inet.inet.ddos || {}).scrub, n = sc && sc.on && parseCidr(String(sc.prefix || ''));
  return !!(n && sameNet(ip, n.net, n.bits));
}
/** 業者的邊界：這個封包要不要在這裡被丟掉。回傳原因或 null（forward.js 在網際網路那一台呼叫） */
export function ddosDrop(state, inet, pkt) {
  if (!inet.inet.ddos) return null;
  // Flowspec 不管是不是回應：符合的都處理（規則寫太寬，連員工查 DNS 的回應也會被丟）
  const r = fsMatch(inet, pkt);
  if (r && !(+r.rate > 0)) return `${inet.name} 的 Flowspec 規則「${fsText(r)}」：在業者的邊界就丟掉（不分好壞，符合的全部丟）`;
  if (pkt.flood && scrubbing(inet, pkt.dst)) return `${inet.name} 的清洗中心濾掉了往 ${fmtIp(pkt.dst)} 的攻擊流量，只把乾淨的流量送回客戶`;
  return null;
}
/** 灌滿線路的洪水在業者那一端被限速到多少（Flowspec 的 traffic-rate > 0） */
export function ddosRate(inet, a) {
  if (!inet || !inet.inet || !inet.inet.ddos) return null;
  const dst = parseIp(a.ip || '');
  const r = dst == null ? null : fsMatch(inet, { dst, proto: a.kind === 'syn' ? 'tcp' : a.kind || 'udp', sport: a.sport, dport: a.port });
  return r && +r.rate > 0 ? +r.rate : null;
}
