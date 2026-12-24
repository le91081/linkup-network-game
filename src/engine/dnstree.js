// 網際網路的 DNS 委派：根、TLD 與遊戲照真的做的網域，各由哪幾台權威伺服器負責（名稱與 IPv4）、父區域裡的 DS，以及每個區域簽章的樣子。
// 2026-12-24 從根伺服器一層一層用 dig +trace 的查法（RD=0、DO=1）實際問到的：TTL 是委派裡的（父區域回的），不是子區域自己的。
// 不遞迴的查詢（engine/dnsrd.js）與權威伺服器的回答（engine/dnsauth.js：dig +trace、dig @a.root-servers.net）用這一份；區域的 SOA 在 engine/dnsneg.js

/**
 * 一個區域：size 是委派的回答（DO=1）扣掉問題裡的名稱之後的位元組數、ns 是「名稱 位址」、ds 是「key tag 演算法 雜湊種類 雜湊值」、
 * sig 是簽 DS 的 RRSIG 的「演算法 key tag 簽章的位元組數」（簽的是父區域）
 */
const Z = (size, ttl, ns, ds = '', dsTtl = 0, sig = '') => {
  const [alg, tag, len] = sig.split(' ').map(Number);
  return { size, ttl, ns: ns.split(', ').map((x) => { const [name, ip] = x.split(' '); return { name, ip }; }), ds: ds ? ds.split(' | ') : [], dsTtl, sig: sig ? { alg, tag, len } : null };
};
export const TREE = {
  '': Z(0, 518400, 'a.root-servers.net 198.41.0.4, b.root-servers.net 170.247.170.2, c.root-servers.net 192.33.4.12, d.root-servers.net 199.7.91.13, e.root-servers.net 192.203.230.10, f.root-servers.net 192.5.5.241, g.root-servers.net 192.112.36.4, h.root-servers.net 198.97.190.53, i.root-servers.net 192.36.148.17, j.root-servers.net 192.58.128.30, k.root-servers.net 193.0.14.129, l.root-servers.net 199.7.83.42, m.root-servers.net 202.12.27.33'),
  com: Z(1158, 172800, 'a.gtld-servers.net 192.5.6.30, b.gtld-servers.net 192.33.14.30, c.gtld-servers.net 192.26.92.30, d.gtld-servers.net 192.31.80.30, e.gtld-servers.net 192.12.94.30, f.gtld-servers.net 192.35.51.30, g.gtld-servers.net 192.42.93.30, h.gtld-servers.net 192.54.112.30, i.gtld-servers.net 192.43.172.30, j.gtld-servers.net 192.48.79.30, k.gtld-servers.net 192.52.178.30, l.gtld-servers.net 192.41.162.30, m.gtld-servers.net 192.55.83.30', '19718 13 2 8ACBB0CD28F41250A80A491389424D341522D946B0DA0C0291F2D3D771D7805A', 86400, '8 8763 256'),
  net: Z(1155, 172800, 'a.gtld-servers.net 192.5.6.30, b.gtld-servers.net 192.33.14.30, c.gtld-servers.net 192.26.92.30, d.gtld-servers.net 192.31.80.30, e.gtld-servers.net 192.12.94.30, f.gtld-servers.net 192.35.51.30, g.gtld-servers.net 192.42.93.30, h.gtld-servers.net 192.54.112.30, i.gtld-servers.net 192.43.172.30, j.gtld-servers.net 192.48.79.30, k.gtld-servers.net 192.52.178.30, l.gtld-servers.net 192.41.162.30, m.gtld-servers.net 192.55.83.30', '37331 13 2 2F0BEC2D6F79DFBD1D08FD21A3AF92D0E39A4B9EF1E3F4111FFF282490DA453B', 86400, '8 8763 256'),
  org: Z(747, 172800, 'v0n0.pir-ns.org 199.19.56.1, v0n1.pir-ns.org 199.19.54.1, v0n2.pir-ns.org 199.19.53.1, v0n3.pir-ns.org 199.19.57.1, v2n0.pir-ns.org 199.249.112.1, v2n1.pir-ns.org 199.249.120.1', '725 8 2 EB3881030D9D34BB7BC40DDC5A198E7C830804C03FB6AA982592946DEB27BEBE', 86400, '8 8763 256'),
  io: Z(610, 172800, 'a0.nic.io 65.22.160.17, a2.nic.io 65.22.163.17, b0.nic.io 65.22.161.17, c0.nic.io 65.22.162.17', '38690 8 2 CBBD98BAEBCB9D11549EAC108A886477BCDA920203171AF252FA392244AA3A1B', 86400, '8 8763 256'),
  edu: Z(1157, 172800, 'a.edu-servers.net 192.5.6.30, b.edu-servers.net 192.33.14.30, c.edu-servers.net 192.26.92.30, d.edu-servers.net 192.31.80.30, e.edu-servers.net 192.12.94.30, f.edu-servers.net 192.35.51.30, g.edu-servers.net 192.42.93.30, h.edu-servers.net 192.54.112.30, i.edu-servers.net 192.43.172.30, j.edu-servers.net 192.48.79.30, k.edu-servers.net 192.52.178.30, l.edu-servers.net 192.41.162.30, m.edu-servers.net 192.55.83.30', '35663 13 2 A2E1614291831A4746B5AC52B4B345357687271E85353082741F1CF3D06A4C1D', 86400, '8 8763 256'),
  gov: Z(605, 172800, 'a.ns.gov 199.33.230.1, b.ns.gov 199.33.231.1, c.ns.gov 199.33.232.1, d.ns.gov 199.33.233.1', '2536 13 2 0BAF26B7BBF313A859046FD3B1EE49DDFBA33934CFB3E717C21E2A2935C2F259', 86400, '8 8763 256'),
  info: Z(806, 172800, 'a0.info.afilias-nst.info 199.254.31.1, a2.info.afilias-nst.info 199.249.113.1, b0.info.afilias-nst.org 199.254.48.1, b2.info.afilias-nst.org 199.249.121.1, c0.info.afilias-nst.info 199.254.49.1, d0.info.afilias-nst.org 199.254.50.1', '9986 8 2 8D61A24555B582725E925161677B74D76A164EE760D507F49308F3187068CB3C', 86400, '8 8763 256'),
  biz: Z(791, 172800, 'a.gtld.biz 156.154.124.65, b.gtld.biz 156.154.125.65, c.gtld.biz 156.154.127.65, m.gtld.biz 204.74.105.1, n.gtld.biz 204.74.107.1, w.gtld.biz 37.209.192.13, x.gtld.biz 37.209.194.13, y.gtld.biz 37.209.196.13', '13117 13 2 74C0BAFE1D26F609B60FEA8EC763FB74B0DD1DD56E34B4425D2BA6F7E134E1B3', 86400, '8 8763 256'),
  ai: Z(744, 172800, 'v0n0.nic.ai 199.115.152.1, v0n1.nic.ai 199.115.153.1, v0n2.nic.ai 199.115.154.1, v0n3.nic.ai 199.115.155.1, v2n0.nic.ai 199.115.156.1, v2n1.nic.ai 199.115.157.1', '1814 8 2 8D4293E0E8AE7D9BE73DEF27D95203EE3EFAF532E2E4B2E4C44F0A7970F94CCA', 86400, '8 8763 256'),
  me: Z(671, 172800, 'a0.nic.me 199.253.59.1, a2.nic.me 199.249.119.1, b0.nic.me 199.253.60.1, b2.nic.me 199.249.127.1, c0.nic.me 199.253.61.1', '11657 8 2 104FA3CADF5B1A6F3892EEF5494E505455FC390E0229CB4EFC0DDC3CA1A6282E', 86400, '8 8763 256'),
  tv: Z(726, 172800, 'a.nic.tv 37.209.192.6, b.nic.tv 37.209.194.6, c.nic.tv 37.209.196.6, x.nic.tv 156.154.103.22, y.nic.tv 156.154.104.22, z.nic.tv 156.154.105.22', '57277 8 2 CDF61FAF1EBC9D83D5BC3D9DE22E794AE8ACDB0475EA8CF27E92CC00F0C3F5F9', 86400, '8 8763 256'),
  cc: Z(619, 172800, 'ac1.nstld.com 192.42.173.30, ac2.nstld.com 192.42.174.30, ac3.nstld.com 192.42.175.30, ac4.nstld.com 192.42.176.30', '12593 13 2 76C92B9658952300362223772AB555E284B70FD8A107DB4930150A8156E09451', 86400, '8 8763 256'),
  us: Z(848, 172800, 'b.cctld.us 156.154.125.70, f.cctld.us 209.173.58.70, k.cctld.us 156.154.128.70, m.cctld.us 204.74.105.1, n.cctld.us 204.74.107.1, w.cctld.us 37.209.192.15, x.cctld.us 37.209.194.15, y.cctld.us 37.209.196.15', '59017 8 2 7DAF469D42B5D8E5537FD4DD4B6057710E9A61F72C32EB7FB6526F52277EC2B0', 86400, '8 8763 256'),
  uk: Z(866, 172800, 'dns1.nic.uk 213.248.216.1, dns2.nic.uk 103.49.80.1, dns3.nic.uk 213.248.220.1, dns4.nic.uk 43.230.48.1, nsa.nic.uk 156.154.100.3, nsb.nic.uk 156.154.101.3, nsc.nic.uk 156.154.102.3, nsd.nic.uk 156.154.103.3', '43876 8 2 A107ED2AC1BD14D924173BC7E827A1153582072394F9272BA37E2353BC659603', 86400, '8 8763 256'),
  jp: Z(818, 172800, 'a.dns.jp 203.119.1.1, b.dns.jp 202.12.30.131, c.dns.jp 156.154.100.5, d.dns.jp 210.138.175.244, e.dns.jp 192.50.43.53, f.dns.jp 150.100.6.8, g.dns.jp 203.119.40.1, h.dns.jp 161.232.72.25', '6961 8 2 0E3440E8EE2675CDC029402FD73C0E3615AD978DE3692B9B161ECE823ED3580C', 86400, '8 8763 256'),
  de: Z(738, 172800, 'a.nic.de 194.0.0.53, f.nic.de 81.91.164.5, l.de.net 77.67.63.105, n.de.net 194.146.107.6, s.de.net 195.243.137.26, z.nic.de 194.246.96.1', '26755 8 2 F341357809A5954311CCB82ADE114C6C1D724A75C0395137AA3978035425E78D', 86400, '8 8763 256'),
  google: Z(718, 172800, 'ns-tld1.charlestonroadregistry.com 216.239.32.105, ns-tld2.charlestonroadregistry.com 216.239.34.105, ns-tld3.charlestonroadregistry.com 216.239.36.105, ns-tld4.charlestonroadregistry.com 216.239.38.105, ns-tld5.charlestonroadregistry.com 216.239.60.105', '6125 8 2 80F8B78D23107153578BAD3800E9543500474E5C30C29698B40A3DB23ED9DA9F', 86400, '8 8763 256'),
  dev: Z(718, 172800, 'ns-tld1.charlestonroadregistry.com 216.239.32.105, ns-tld2.charlestonroadregistry.com 216.239.34.105, ns-tld3.charlestonroadregistry.com 216.239.36.105, ns-tld4.charlestonroadregistry.com 216.239.38.105, ns-tld5.charlestonroadregistry.com 216.239.60.105', '60074 8 2 B942E2CE5AEBF62FCA59D05707E6DBB795211D540D8ADBA02E9E89E833424785', 86400, '8 8763 256'),
  app: Z(718, 172800, 'ns-tld1.charlestonroadregistry.com 216.239.32.105, ns-tld2.charlestonroadregistry.com 216.239.34.105, ns-tld3.charlestonroadregistry.com 216.239.36.105, ns-tld4.charlestonroadregistry.com 216.239.38.105, ns-tld5.charlestonroadregistry.com 216.239.60.105', '23684 8 2 3A5CC8A31E02C94ABA6461912FABB7E9F5E34957BB6114A55A864D96AEC31836', 86400, '8 8763 256'),
  co: Z(614, 172800, 'a.registrydns.co 194.169.218.57, b.registrydns.co 185.24.64.57, c.registrydns.co 212.18.248.57, d.registrydns.co 212.18.249.57', '7786 8 2 EB84F864CBE86E913796D2C8DD81933AA2C94BBCFB73419A42250BC4650B081B', 86400, '8 8763 256'),
  xyz: Z(666, 172800, 'generationxyz.nic.xyz 212.18.249.42, x.nic.xyz 194.169.218.42, y.nic.xyz 185.24.64.42, z.nic.xyz 212.18.248.42', '3599 8 2 B9733869BC84C86BB59D102BA5DA6B27B2088552332A39DCD54BC4E8D66B0499 | 18130 8 2 5AA5961266594CCEAC50949A99219FE004F130E1864A427143E9FF2E641CAC6F', 86400, '8 8763 256'),
  cn: Z(709, 172800, 'a.dns.cn 203.119.25.1, b.dns.cn 203.119.26.1, c.dns.cn 203.119.27.1, d.dns.cn 203.119.28.1, e.dns.cn 203.119.29.1, ns.cernet.net 202.112.0.44', '33094 8 2 CCCF13ED73A83244F7D2936F0B6C3507D85C3EBC5E1BE4FB644064BC5B5FE3B2', 86400, '8 8763 256'),
  hk: Z(912, 172800, 'c.hkirc.net.hk 203.119.2.218, d.hkirc.net.hk 203.119.87.218, m.hkirc.net.hk 125.208.49.10, t.hkirc.net.hk 202.12.31.53, u.hkirc.net.hk 210.201.138.58, v.hkirc.net.hk 204.61.216.46, x.hkirc.net.hk 202.45.188.39, y.hkirc.net.hk 137.189.6.21, z.hkirc.net.hk 194.146.106.70', '7399 8 2 489E1F11A29AA73FC386BBF67D0D16CBC196F78141D186B0AAF64E996015E95A', 86400, '8 8763 256'),
  sg: Z(706, 172800, 'dsany2.sgnic.sg 185.159.197.170, dsany3.sgnic.sg 185.159.198.170, dsany4.sgnic.sg 45.142.220.65, ns4.apnic.net 202.12.31.53, pch.sgzones.sg 204.61.216.57', '26329 8 2 404A15E6CA2F4CE259D8B2BD13894C7823A9513973103C962FF52BFC57A380AF', 86400, '8 8763 256'),
  kr: Z(670, 172800, 'b.dns.kr 210.101.60.1, c.dns.kr 210.101.61.1, d.dns.kr 203.83.159.1, e.dns.kr 202.30.124.100, f.dns.kr 210.101.62.1, g.dns.kr 202.31.190.1', '64641 13 2 5CE9E65D92DCA71755A778AB80F8D6C57053AEA6CD57CB6B28B0A0581CE852DC', 86400, '8 8763 256'),
  tw: Z(864, 172800, 'a.dns.tw 203.73.24.25, anytld.apnic.net 202.12.31.53, b.dns.tw 210.201.138.58, c.dns.tw 203.66.87.201, d.dns.tw 60.199.165.186, e.dns.tw 211.20.231.11, f.dns.tw 40.65.125.222, g.dns.tw 34.141.111.176, h.dns.tw 204.61.216.119', '46902 13 2 87ED52E8006F720751FB4F13D4BF3F28A2C267B33883EE52209C2BC3681233E6', 86400, '8 8763 256'),
  'in-addr.arpa': Z(887, 172800, 'a.in-addr-servers.arpa 199.180.182.53, b.in-addr-servers.arpa 199.253.183.183, c.in-addr-servers.arpa 196.216.169.10, d.in-addr-servers.arpa 200.10.60.53, e.in-addr-servers.arpa 203.119.86.101, f.in-addr-servers.arpa 193.0.9.1', '63982 8 2 AAF4FB5D213EF25AE44679032EBE3514C487D7ABD99D7F5FEC3383D030733C73 | 53696 8 2 13E5501C56B20394DA921B51412D48B7089C5EB6957A7C58553C4D4D424F04DF | 54956 8 2 E0E2BF5CFBD66572CA05EC18267D91509BA6A9405AF05C3FD4141DFA45200C08 | 47054 8 2 5CAFCCEC201D1933B4C9F6A9C8F51E51F3B39979058AC21B8DF1B1F281CBC6F2', 86400, '8 14568 256'),
  'example.com': Z(493, 172800, 'elliott.ns.cloudflare.com 108.162.195.228, hera.ns.cloudflare.com 108.162.192.162', '2371 13 2 C988EC423E3880EB8DD8A46FE06CA230EE23F35B578D64E78B29C3E1C83D245A', 86400, '13 65344 64'),
  'example.org': Z(297, 3600, 'katelyn.ns.cloudflare.com 172.64.34.235, mitch.ns.cloudflare.com 108.162.193.208', '2371 13 2 169521AB547DF3A14C1719A0F0D5289278E22682B53CE9F22D379B922125BF98', 3600, '8 11859 128'),
  'google.com': Z(632, 172800, 'ns1.google.com 216.239.32.10, ns2.google.com 216.239.34.10, ns3.google.com 216.239.36.10, ns4.google.com 216.239.38.10'),
  'dns.google': Z(527, 10800, 'ns1.zdns.google 216.239.32.114, ns2.zdns.google 216.239.34.114, ns3.zdns.google 216.239.36.114, ns4.zdns.google 216.239.38.114', '56044 8 2 1B0A7E90AA6B1AC65AA5B573EFC44ABF6CB2559444251B997103D2E40C351B08', 900, '8 11335 128'),
  'wikipedia.org': Z(708, 3600, 'ns0.wikimedia.org 208.80.154.238, ns1.wikimedia.org 208.80.153.231, ns2.wikimedia.org 198.35.27.27'),
  'wikimedia.org': Z(698, 3600, 'ns0.wikimedia.org 208.80.154.238, ns1.wikimedia.org 208.80.153.231, ns2.wikimedia.org 198.35.27.27'),
  'cloudflare-dns.com': Z(360, 172800, 'ns1.cloudflare-dns.com 162.159.0.33, ns2.cloudflare-dns.com 162.159.1.33, ns3.cloudflare-dns.com 162.159.2.9', '2371 13 2 F52DBA4AAEA13A1F457C0FB4C1953F40E16AFC5C5E79EDF7CEED0FCF0CBD81F0', 86400, '13 65344 64'),
  'mozilla.cloudflare-dns.com': Z(244, 300, 'dorthy.ns.cloudflare.com 172.64.32.249, terin.ns.cloudflare.com 173.245.59.236', '2371 13 2 DBDC73A667EE3F66AC27B4A38BE6E6315ED4BEBC331866E3C5B2006D6739DFF5', 300, '13 34505 64'),
  'amazonaws.com': Z(564, 172800, 'ns-1321.awsdns-37.org 205.251.197.41, ns-1670.awsdns-16.co.uk 205.251.198.134, ns-27.awsdns-03.com 205.251.192.27, ns-967.awsdns-56.net 205.251.195.199'),
  'ap-northeast-1.amazonaws.com': Z(164, 46291, 'ns-1007.awsdns-61.net 205.251.195.239, ns-1419.awsdns-49.org 205.251.197.139, ns-1941.awsdns-50.co.uk 205.251.199.149, ns-68.awsdns-08.com 205.251.192.68'),
  'ec2.ap-northeast-1.amazonaws.com': Z(164, 7200, 'ns-1359.awsdns-41.org 205.251.197.79, ns-2023.awsdns-60.co.uk 205.251.199.231, ns-224.awsdns-28.com 205.251.192.224, ns-632.awsdns-15.net 205.251.194.120'),
  'terraform.io': Z(650, 3600, 'ns-1228.awsdns-25.org 205.251.196.204, ns-1672.awsdns-17.co.uk 205.251.198.136, ns-297.awsdns-37.com 205.251.193.41, ns-702.awsdns-23.net 205.251.194.190'),
  '8.in-addr.arpa': Z(412, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '26212 8 2 98FD4F1AB66C271814D78791D26CDC3390DD9650D275ADBFDA8F2FDA8F9B9175', 86400, '8 60126 128'),
  '8.8.8.in-addr.arpa': Z(324, 86400, 'ns1.google.com 216.239.32.10, ns2.google.com 216.239.34.10, ns3.google.com 216.239.36.10, ns4.google.com 216.239.38.10'),
  '4.8.8.in-addr.arpa': Z(324, 86400, 'ns1.google.com 216.239.32.10, ns2.google.com 216.239.34.10, ns3.google.com 216.239.36.10, ns4.google.com 216.239.38.10'),
  '1.in-addr.arpa': Z(426, 86400, 'apnic.authdns.ripe.net 193.0.9.9, ns1.apnic.net 203.119.42.53, ns2.apnic.net 203.119.95.53, ns3.lacnic.net 200.3.13.14, rirns.arin.net 199.253.249.53', '43707 13 2 90867C2CAA60E545F8178736BEA481492C81D544FDAE2FFDA0BB17ECC57D3017', 86400, '8 60126 128'),
  '1.1.1.in-addr.arpa': Z(234, 86400, 'alec.ns.cloudflare.com 108.162.193.59, mira.ns.cloudflare.com 172.64.32.204'),
  '93.in-addr.arpa': Z(436, 86400, 'ns3.afrinic.net 204.61.216.100, ns3.lacnic.net 200.3.13.14, ns4.apnic.net 202.12.31.53, pri.authdns.ripe.net 193.0.9.5, rirns.arin.net 199.253.249.53', '16647 13 2 CD0551AB31183F1B3CFDF351573660B65C9969D2A8F26FA269D22979D8771DE8', 86400, '8 60126 128'),
  '168.in-addr.arpa': Z(414, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '29485 8 2 809D31870E2E0F2EDB2B35E6882C7549A7DAFD972F6409491E6E3585F31643E7', 86400, '8 60126 128'),
  '95.168.in-addr.arpa': Z(338, 172800, 'ans1.hinet.net 168.95.192.15, ans2.hinet.net 203.74.116.215'),
  '1.95.168.in-addr.arpa': Z(102, 86400, 'vns1.hinet.net 168.95.192.3, vns2.hinet.net 203.74.116.212'),
  '52.in-addr.arpa': Z(413, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '37915 8 2 6D174AB775ACBCD38EE742BD94EA0498FFCCC923E39033616593CDF365838C02', 86400, '8 60126 128'),
  '161.119.52.in-addr.arpa': Z(387, 86400, 'ns-1376.awsdns-44.org 205.251.197.96, ns-1875.awsdns-42.co.uk 205.251.199.83, ns-380.awsdns-47.com 205.251.193.124, ns-672.awsdns-20.net 205.251.194.160'),
  '198.in-addr.arpa': Z(414, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '38425 8 2 5D11A7E945A7A04DBC9C5E6FB02A87319AABB8A4C44F336F2640BE95A322EC84', 86400, '8 60126 128'),
  '216.in-addr.arpa': Z(414, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '27937 8 2 ECD954713E1F0F2D3155BFAA5C8CD26F7CE854D768741A8F51406B0A8B3CC4B2', 86400, '8 60126 128'),
  '35.239.216.in-addr.arpa': Z(330, 86400, 'ns1.google.com 216.239.32.10, ns2.google.com 216.239.34.10, ns3.google.com 216.239.36.10, ns4.google.com 216.239.38.10'),
  '104.in-addr.arpa': Z(414, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '40042 8 2 B88341BD64E1A398866CBCFE8467425F5F9F370824852C8E6DBE093C85BD6583', 86400, '8 60126 128'),
  '16.104.in-addr.arpa': Z(305, 86400, 'cruz.ns.cloudflare.com 173.245.58.88, kevin.ns.cloudflare.com 172.64.33.191'),
  '203.in-addr.arpa': Z(428, 86400, 'apnic.authdns.ripe.net 193.0.9.9, ns1.apnic.net 203.119.42.53, ns2.apnic.net 203.119.95.53, ns3.lacnic.net 200.3.13.14, rirns.arin.net 199.253.249.53', '62187 13 2 31F1BFC2F95FBEB1CEA109D86641F6F533AC143F873E58B3266EBE69D817945C', 86400, '8 60126 128'),
  '151.in-addr.arpa': Z(437, 86400, 'ns3.afrinic.net 204.61.216.100, ns3.lacnic.net 200.3.13.14, ns4.apnic.net 202.12.31.53, pri.authdns.ripe.net 193.0.9.5, rirns.arin.net 199.253.249.53', '33422 13 2 5BB123266E18D985C75AD39A56A98D2ACD9F9D5ED429594E842F2234F1CA342A', 86400, '8 60126 128'),
  '103.in-addr.arpa': Z(428, 86400, 'apnic.authdns.ripe.net 193.0.9.9, ns1.apnic.net 203.119.42.53, ns2.apnic.net 203.119.95.53, ns3.lacnic.net 200.3.13.14, rirns.arin.net 199.253.249.53', '50754 13 2 49A6E29F876EB81C62AC208AD136CF2746AEEB5480FD408C8BA2259205CEDEB5', 86400, '8 60126 128'),
  '166.102.103.in-addr.arpa': Z(252, 86400, 'ns0.wikimedia.org 208.80.154.238, ns1.wikimedia.org 208.80.153.231, ns2.wikimedia.org 198.35.27.27'),
  '10.in-addr.arpa': Z(340, 86400, 'blackhole-1.iana.org 192.175.48.6, blackhole-2.iana.org 192.175.48.42'),
  '192.in-addr.arpa': Z(414, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '58315 8 2 8EC5D588C592B46119617F748A07C0163AB9F578214784A4C6C338E6081D8465', 86400, '8 60126 128'),
  '168.192.in-addr.arpa': Z(307, 86400, 'blackhole-1.iana.org 192.175.48.6, blackhole-2.iana.org 192.175.48.42'),
  '172.in-addr.arpa': Z(414, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '34240 8 2 251F12CE69BDCDD431B87F23FAEE9A81B5CD99FBCE23EA58E2C33A3189F3A555', 86400, '8 60126 128'),
  '16.172.in-addr.arpa': Z(305, 86400, 'blackhole-1.iana.org 192.175.48.6, blackhole-2.iana.org 192.175.48.42'),
  '9.in-addr.arpa': Z(412, 86400, 'arin.authdns.ripe.net 193.0.9.10, r.arin.net 199.180.180.63, u.arin.net 204.61.216.50, x.arin.net 199.180.180.63, y.arin.net 192.82.134.30, z.arin.net 199.180.180.63', '32980 8 2 0089A676C797C8E61EC0F440336C670C949374B95E15A747914097B17A56BC80', 86400, '8 60126 128'),
  '9.9.9.in-addr.arpa': Z(567, 86400, 'secondary1.xsjc2.infra.6panb.ch 205.207.155.60, secondary1.xsjc2.rrdns.pch.net 205.207.155.60, secondary1.xzrh1.infra.6panb.ch 195.176.255.135, secondary1.xzrh1.rrdns.pch.net 195.176.255.135', '38533 13 4 35E190E340EF96912C764208FF815CCF2A8B26755A0BBADDD9E5113589C5147780A1D905AF51FE9805E73C620487C200 | 38533 13 2 BAB69226DCA233AFF623B3F1BF2C05D3AA05B048B1DB23D35EF64E7DAE7B4E42 | 26501 8 2 727C19260F52E0E8210D084FD99264EB5BA1E1FC6BB0CBA92559E945EF3F703D', 86400, '8 40248 128'),
};

/**
 * 區域自己的簽章：「演算法 key tag 簽章的位元組數 有效期（秒） 證明沒有的記錄（NSEC、NSEC3）的 TTL」。
 * n3：用 NSEC3 的區域的參數「雜湊 旗標 次數 鹽」（旗標 1 是 opt-out：沒有簽章的子網域不列進去），next 是頂端那一筆指到的下一個；up：名稱的雜湊寫成大寫；types：頂端有哪些類型
 */
const S = (v, n3 = '', next = '', up = 0, types = 'NS SOA RRSIG DNSKEY NSEC3PARAM') => {
  const [alg, tag, len, val, ttl] = v.split(' ').map(Number), [hash, flags, iter, salt] = n3.split(' ');
  return { alg, tag, len, val, ttl, n3: n3 ? { hash: +hash, flags: +flags, iter: +iter, salt, next, up: !!up, types } : null };
};
export const SIGNER = {
  '': S('8 8763 256 1126800 86400'),
  ai: S('8 64629 128 1819800 3600', '1 1 0 -', 'BADN3M5DA5VK1A8H6O5EDVJCEIOCHSKF'),
  app: S('8 18346 128 1900800 900', '1 0 1 139FCA6C02909936', '4LFQUERFTUQBI7RHTNJV0A9QPA1LNO76'),
  arpa: S('8 14568 256 1126800 86400'),
  'in-addr.arpa': S('8 60126 128 1803913 3600'),
  '1.in-addr.arpa': S('13 32343 64 1301400 3600'),
  '103.in-addr.arpa': S('13 14173 64 1301400 3600'),
  '104.in-addr.arpa': S('8 4188 128 1213200 10800'),
  '151.in-addr.arpa': S('13 33422 64 1215000 3600'),
  '168.in-addr.arpa': S('8 14859 128 1213200 10800'),
  '172.in-addr.arpa': S('8 45753 128 1213200 10800'),
  '192.in-addr.arpa': S('8 37311 128 1213200 10800'),
  '198.in-addr.arpa': S('8 12600 128 1213200 10800'),
  '203.in-addr.arpa': S('13 32716 64 1301400 3600'),
  '216.in-addr.arpa': S('8 18129 128 1213200 10800'),
  '52.in-addr.arpa': S('8 43440 128 1213200 10800'),
  '8.in-addr.arpa': S('8 53889 128 1213200 10800'),
  '9.9.9.in-addr.arpa': S('13 29865 64 1215000 0'),
  '93.in-addr.arpa': S('13 16647 64 1215000 3600'),
  biz: S('13 63568 64 1213200 900', '1 1 0 -', 'KOONOHJLFE9HHUFMV2NTUPBF0E6V6UJU', 0, 'NS SOA RRSIG DNSKEY NSEC3PARAM TYPE65534'),
  cc: S('13 20223 64 604800 86400', '1 1 0 -', 'RQGHSBUQ2OASGK37PIQ69OV5FT4QOHNG', 1),
  cn: S('8 27768 128 2595600 21600', '1 1 10 AEF123AB', '3QM14FQ32F1CJFTP8D3J5BCTNP5BIELO'),
  com: S('13 65344 64 609000 900', '1 1 0 -', 'CK0Q35HRS4H76G6CHNB9414CJN6S5UPL', 1),
  'cloudflare-dns.com': S('13 34505 64 180000 0'),
  'mozilla.cloudflare-dns.com': S('13 34505 64 180000 0'),
  'example.com': S('13 34505 64 180000 0'),
  de: S('8 32911 128 1215000 7200', '1 1 0 -', 'A0D5F6VETKD4HE1UG3NJGF20U4QMCIAQ'),
  dev: S('8 994 128 1900800 300', '1 0 1 B7B0891083980E59', '6N3EJV36J2D640U1M4FI5PPA14U9UKCC'),
  edu: S('13 32951 64 609000 900', '1 1 0 -', '9IRJMUEL398SEJH8CRDIK2H2K85K5243', 1),
  google: S('8 11335 128 1900800 900', '1 0 1 379B1838B7824DD7', '6HPI939KUQAS2084VS7E9M863L1HO74P'),
  'dns.google': S('8 51705 128 1900800 0'),
  gov: S('13 35496 64 180000 300'),
  hk: S('8 43005 128 2595600 86400', '1 1 10 D2DF0155', '9JD0PNC63QEHT391S4A5RIF1ORFQC1T9'),
  info: S('8 54891 128 1819800 3600', '1 1 0 -', '59NS6LAE1SQKBMQDG1JI6J7DSMMHV036'),
  io: S('8 4300 128 1819800 3600', '1 1 0 -', 'J2M5M3MM2RTC05ESL3PPFPRSNK4KBJU3'),
  jp: S('8 64890 128 2592000 900', '1 1 0 -', 'B9GCLVHJOFB3318PIQ42MAJLDH459SFM'),
  kr: S('13 23196 64 1213200 900', '1 1 0 -', 'ECQHR02MSAFM4ODM1UUHO9RM2RF15GNI', 1),
  me: S('8 45880 128 1819800 3600', '1 1 0 -', 'DGARP4FT0K10PILUC03L7ED6FQ9LPI4A'),
  net: S('13 3840 64 609000 900', '1 1 0 -', 'A1RTLNPGULOGN7B9A62SHJE1U3TTP8DR', 1),
  org: S('8 11859 128 1819800 3600', '1 1 0 -', 'MVNQDAK8E93KA8KEADH276U3R895PJS6'),
  'example.org': S('13 34505 64 180000 0'),
  sg: S('8 51955 256 633701 3600', '1 1 0 -', 'SK32SH4GDB5RF98FKV0RJ4S8U1DTU90T'),
  tv: S('8 53769 160 1213200 900', '1 1 0 -', 'E7RKD4N50A00N7EL2P6AD3QGPF01P111'),
  tw: S('13 43600 64 2595600 900', '1 1 0 -', '5CV5H40UUKARFGRHOJ6NC0PRVF3J5I8E', 1),
  'com.tw': S('13 47749 64 2595600 900', '1 1 0 -', 'DIB4V035Q8N8FEU1D6N4NAR7325H8V02', 1),
  'edu.tw': S('8 17073 128 349200 300', '1 0 10 D2', 'OTA53A87L8LE1L66IMPM2LK5K7LL84EJ', 1, 'NS SOA TXT RRSIG DNSKEY NSEC3PARAM'),
  'idv.tw': S('13 22436 64 2595600 900', '1 1 0 -', 'TA0OS1L6A4QPVVIU1P96FGQ7UHR0EV6V', 1),
  'net.tw': S('13 59265 64 2592000 900', '1 1 0 -', 'JTBSMFMG98KCCVIJ8BQUA252E0GE57RT', 1),
  'org.tw': S('13 41524 64 2592000 900', '1 1 0 -', 'DQ289J6UNIV1G8Q6571JFS78C55KN8MF', 1),
  uk: S('8 64744 256 3025031 10800', '1 1 0 -', 'U1G6AVNC37MT4HAJ92ES0KP81JT1ILJN', 0, 'NS SOA TXT RRSIG DNSKEY NSEC3PARAM CDS CDNSKEY TYPE65534'),
  us: S('8 54159 160 1213200 900', '1 1 0 -', 'R0MEN30O2A9CJN3TJP2MEEOU3FVPIG9U', 0, 'NS SOA RRSIG DNSKEY NSEC3PARAM TYPE65534'),
  xyz: S('8 65206 128 2597400 900', '1 1 0 -', '2TK0CUJSMAHP868J46TQFRKLDF09AVL0'),
};
/** 沒有簽章的反查區域：上一層用 NSEC 證明它沒有 DS，NSEC 的下一個名稱 */
export const NSEC_NEXT = {
  '161.119.52.in-addr.arpa': '162.119.52.in-addr.arpa',
  '35.239.216.in-addr.arpa': '36.239.216.in-addr.arpa',
  '16.104.in-addr.arpa': '128.160.104.in-addr.arpa',
  '166.102.103.in-addr.arpa': '167.102.103.in-addr.arpa',
  '10.in-addr.arpa': '100.in-addr.arpa',
  '168.192.in-addr.arpa': '0.169.192.in-addr.arpa',
  '16.172.in-addr.arpa': '160.172.in-addr.arpa',
  '8.8.8.in-addr.arpa': '80.8.8.in-addr.arpa',
  '95.168.in-addr.arpa': '96.168.in-addr.arpa',
  '1.1.1.in-addr.arpa': '100.1.1.in-addr.arpa',
  '4.8.8.in-addr.arpa': '40.8.8.in-addr.arpa',
};
/** 根伺服器說沒有這個 TLD 的時候，NSEC 證明它前後兩個 TLD 之間沒有別的（「前 後」；兩個的類型都是 NS DS RRSIG NSEC） */
export const ROOT_GAP = {
  example: 'events exchange', local: 'loans locker', localhost: 'loans locker', localdomain: 'loans locker', localnet: 'loans locker', lan: 'lamer land', home: 'holiday homedepot',
  corp: 'coop corsica', internal: 'int international', intranet: 'international intuit', test: 'tennis teva', invalid: 'intuit investments', private: 'prime pro', domain: 'dog domains', lab: 'la lacaixa', workgroup: 'work works',
};

/** 每個區域的權威伺服器多久回答（毫秒，從台灣問的）；沒有量的是 AUTH_MS_DEF */
export const AUTH_MS_DEF = 45;
export const AUTH_MS = {
  '': 19, com: 58, net: 63, edu: 61, cc: 62, org: 57, io: 57, info: 66, me: 59, ai: 61, biz: 13, us: 9, tv: 9, gov: 12, google: 11, dev: 10, app: 9, de: 27, jp: 37, hk: 32, xyz: 37, co: 99, uk: 30, kr: 107, sg: 153, cn: 284,
  tw: 8, 'com.tw': 10, 'net.tw': 9, 'org.tw': 10, 'edu.tw': 7, 'gov.tw': 7, 'idv.tw': 8, 'example.com': 7, 'example.org': 8, 'cloudflare-dns.com': 7, 'mozilla.cloudflare-dns.com': 7, 'google.com': 9, 'dns.google': 29,
  'terraform.io': 54, 'amazonaws.com': 6, 'ap-northeast-1.amazonaws.com': 57, 'ec2.ap-northeast-1.amazonaws.com': 81, 'wikipedia.org': 172, 'wikimedia.org': 173,
  'in-addr.arpa': 57, '203.in-addr.arpa': 37, '151.in-addr.arpa': 186, '192.in-addr.arpa': 180, '93.in-addr.arpa': 178, '10.in-addr.arpa': 8, '168.192.in-addr.arpa': 10, '16.172.in-addr.arpa': 9,
  '8.8.8.in-addr.arpa': 43, '35.239.216.in-addr.arpa': 11, '161.119.52.in-addr.arpa': 8, '16.104.in-addr.arpa': 8, '1.1.1.in-addr.arpa': 6, '1.95.168.in-addr.arpa': 8, '166.102.103.in-addr.arpa': 194,
};

/** 名稱落在哪一個有資料的區域（最深的那一個；根是 ''）：HiNet 這種照快取回委派的伺服器回的就是它 */
export function cutOf(name) {
  const labels = String(name).toLowerCase().replace(/\.$/, '').split('.');
  for (let k = 0; k < labels.length; k++) { const z = labels.slice(k).join('.'); if (z && TREE[z]) return z; }
  return '';
}
/** 一個區域的 NS 記錄（線路上的 q.ns 用的格式）；ttl 沒給就照委派的 */
export const nsRecs = (zone, ttl = TREE[zone].ttl) => TREE[zone].ns.map((x) => ({ type: 'NS', name: zone, value: x.name, ttl }));
