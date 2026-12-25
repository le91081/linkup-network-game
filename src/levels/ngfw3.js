// 第六章補充：DNS 過濾被 DoH 繞過（應用程式控管用應用程式 ID 擋 DoH）、零時差的檔案（FortiSandbox 的 inline 與 analytics）
import { makeDevice as D, makeState, setLine } from '../engine/model.js';
import { fortiSession } from '../engine/fortios.js';
import { recompute, runObjective } from '../engine/sim.js';
import { dev } from './util.js';

const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const typeFg = (s, id, lines) => { const F = fortiSession(() => s.devices[id], () => s); for (const l of lines) F.exec(l); };
const CASINO = 'lucky-spin.example', SUPPLY = 'dl.partner-supply.example', NEWS = 'news.example', DOH = 'mozilla.cloudflare-dns.com', DOH_IP = '104.16.248.249';
const web = [{ proto: 'tcp', port: 80 }, { proto: 'tcp', port: 443 }];
const FILE = 'Shipping_Notice_1128.zip';

export const LEVELS107 = [
  {
    id: 'l214', chapter: 6, title: 'DNS 過濾與防毒都開了，還是有漏網之魚', subtitle: 'DoH 繞過 DNS 過濾、應用程式控管、FortiSandbox 的 inline 與事後分析', tags: ['NGFW', 'DoH', 'FortiSandbox', '應用程式控管', 'FortiGate'],
    kbAdd: ['dns-security'],
    brief: `上個月的釣魚事件之後，FortiGate 已經開了 DNS 過濾（擋釣魚、惡意網站與賭博）和防毒，FortiSandbox 也買了。這個月又出了兩件事：稽核發現業務自己的筆電（BYOD）照樣開得了賭博網站；供應商的網站被駭，「出貨通知」的壓縮檔裡是新的木馬 —— 會計第一個下載、中毒了，FortiSandbox 五分鐘後才回報它是惡意的。BYOD 的筆電沒有 FortiGate 的 CA，老闆仍然不准解密 HTTPS。請把這兩個洞補起來，供應商的網站還是要能用。`,
    given: [
      ['FortiGate', 'internal 192.168.1.1/24 → wan1（政策 #1「上網」：DNS 過濾 corp-dns、防毒 corp-av、SSL 檢查 no-inspection）'],
      ['FortiSandbox 1000F', '192.168.1.50（FortiGate 用 OFTP、TCP 514 送檔案過去）；FortiGate 上 config system fortisandbox 已經啟用'],
      ['業務的筆電', 'BYOD，Firefox 開了 DNS over HTTPS（Cloudflare，mozilla.cloudflare-dns.com）'],
      ['供應商', `http://${SUPPLY}/${FILE}（被植入的木馬，病毒碼裡還沒有）；https://${SUPPLY} 是正常的下單網站`],
      ['規定', 'SSL 檢查不能用 deep-inspection（BYOD 的筆電沒有 FortiGate 的 CA）'],
    ],
    learn: [
      { t: 'DoH 繞過 DNS 過濾', d: 'DNS 過濾看的是經過 FortiGate 的 DNS 查詢（UDP 53）。瀏覽器開了 DNS over HTTPS 之後，查詢包在一條到 DoH 伺服器的 HTTPS 裡：FortiGate 只看到一條普通的 TCP 443，裡面問了什麼一概不知，DNS 過濾形同虛設。dig、nslookup 用的還是系統的 DNS，所以在終端機測都正常 —— 只有瀏覽器繞過去。' },
      { t: '怎麼擋 DoH', d: '應用程式控管認得 DNS.Over.HTTPS（FortiGuard 應用程式 ID 47816）：大家都知道的 DoH 伺服器看 SNI 就認得出來（至少要 certificate-inspection，不用解密）；自己架的 DoH 伺服器才需要 deep-inspection。不能用類別擋：它屬於網路服務，整個類別擋掉連一般上網都會壞。也可以用政策直接擋掉已知 DoH 伺服器的 443。擋掉之後瀏覽器連不上 DoH，會退回系統的 DNS，又回到 DNS 過濾的掌握。' },
      { t: '沙箱：inline 與事後分析', d: '病毒碼只認得已知的惡意程式。FortiSandbox 把可疑的檔案放進虛擬機器裡執行，看它做了什麼（改登錄檔、連到 C&C、加密檔案）。analytics（事後分析）模式是檔案先給使用者、同時送去分析，結果出來之後才擋得住「之後」的下載 —— 第一個下載的人照樣中毒。inline 模式讓檔案先留在 FortiGate，等沙箱判定完才放行或擋下：使用者要多等幾十秒，但第一個人也被保護到。' },
      { t: 'inline 要兩個地方都打開', d: '防毒設定檔 set fortisandbox-mode inline，加上 config system fortisandbox 的 set inline-scan enable（FortiGate 要先知道這台 FortiSandbox 可以做 inline 掃描）。FortiGate 到 FortiSandbox 走 OFTP（TCP 514）。' },
    ],
    setup() {
      const inet = setLine(D('internet', 'inet', { name: '網際網路', pos: [0, -9] }), 'line1', { type: 'static', gw: '203.0.113.33', mask: '255.255.255.252', assign: '203.0.113.34' });
      inet.inet.hosts.push(
        { ip: '198.51.100.11', name: CASINO, cat: 11, services: web },
        { ip: '198.51.100.49', name: SUPPLY, cat: 49, zeroday: { file: FILE, name: 'W32/Agent.SHPN!tr' }, services: web },
        { ip: '198.51.100.90', name: NEWS, cat: 36, services: web },
        { ip: DOH_IP, name: DOH, cat: 52, services: [{ proto: 'tcp', port: 443 }] },
      );
      Object.assign(inet.inet.dns, { [CASINO]: '198.51.100.11', [SUPPLY]: '198.51.100.49', [NEWS]: '198.51.100.90', [DOH]: DOH_IP });
      return makeState([
        inet,
        D('fg60f', 'fg', {
          name: 'FortiGate', pos: [0, -4],
          init(d) {
            const g = (x) => d.ifaces.find((i) => i.id === x);
            Object.assign(g('wan1'), { ip: '203.0.113.34', mask: '255.255.255.252', gateway: '203.0.113.33' });
            Object.assign(g('internal'), { ip: '192.168.1.1', mask: '255.255.255.0' });
            d.dnsf = { 'corp-dns': { block: [61, 26, 11] } };
            d.av = { 'corp-av': { scan: ['http'], sandbox: 'analytics-suspicious' } };
            d.fsb = { on: true, server: '192.168.1.50' };
            d.policies.push(allow('上網', 'internal', 'wan1', { nat: true, utm: true, ssl: 'no-inspection', dnsf: 'corp-dns', av: 'corp-av' }));
          },
        }),
        D('pc', 'pc1', { name: '會計 PC', pos: [-5, 2], ip: '192.168.1.21', gw: '192.168.1.1', dns: '8.8.8.8' }),
        D('laptop', 'pc2', { name: '業務的筆電（BYOD）', pos: [0, 3], ip: '192.168.1.22', gw: '192.168.1.1', dns: '8.8.8.8', init(d) { d.doh = { app: 'Firefox', host: DOH, ip: DOH_IP }; } }),
        D('fsa1000f', 'fsa', { name: 'FortiSandbox', pos: [5, 1.5], ip: '192.168.1.50', gw: '192.168.1.1' }),
      ], [['inet:line1', 'fg:wan1'], ['pc1:eth0', 'fg:1'], ['pc2:eth0', 'fg:2'], ['fsa:port1', 'fg:3']]);
    },
    objectives: [
      { type: 'https', from: 'pc2', name: CASINO, expect: false, label: `業務的筆電（Firefox）也打不開賭博網站 https://${CASINO}` },
      { type: 'https', from: 'pc1', name: CASINO, expect: false, label: '會計 PC 一樣打不開（DNS 過濾）' },
      {
        type: 'check', label: `「${FILE}」第一次下載就被擋下（不是等事後分析的結果）`,
        test(s) {
          const r = runObjective(s, { type: 'tcp', from: 'pc1', name: SUPPLY, port: 80, expect: false });
          if (!r.pass) return `會計 PC 下載得到 http://${SUPPLY}/${FILE}：${(r.log || []).map((l) => l.text).filter((t) => /防毒|FortiSandbox/.test(t)).pop() || r.reason}`;
          if (/inline/.test(r.reason)) return true;
          return /FortiSandbox/.test(r.reason) ? `這次擋下了，可是靠的是事後分析的結果：第一個下載的人已經中毒了（${r.reason}）` : `下載是被擋下了，可是擋它的不是沙箱：${r.reason}。供應商的網站要能用，只擋這個檔案`;
        },
      },
      { type: 'https', from: 'pc2', name: SUPPLY, label: `供應商的下單網站 https://${SUPPLY} 照常` },
      { type: 'https', from: 'pc2', name: NEWS, label: `一般的網站照常：https://${NEWS}` },
      {
        type: 'check', label: '政策 #1 不解密 HTTPS（沒有 deep-inspection）',
        test(s) {
          const p = dev(s, 'fg').policies.find((x) => x.name === '上網');
          return !p || (p.ssl || 'no-inspection') !== 'deep-inspection' || '政策「上網」的 SSL 檢查是 deep-inspection：BYOD 的筆電沒有 FortiGate 的 CA，每個網站都會跳憑證錯誤（老闆也不准）';
        },
      },
    ],
    hints: [
      '業務的筆電：終端機 dig lucky-spin.example 拿到的是封鎖頁面的位址 208.91.112.55，可是按「測試」，Firefox 是用 HTTPS 問 mozilla.cloudflare-dns.com —— FortiGate 只看到一條到 104.16.248.249 的 TCP 443。',
      'FortiGate →「安全設定檔」：新增應用程式控管清單（例如 block-doh），勾「DNS.Over.HTTPS（應用程式 47816）」；政策 #1 選這個清單，SSL 檢查改成 certificate-inspection（看 SNI 就認得出來，不解密）。Firefox 連不上 DoH 會退回系統的 DNS。',
      '同一頁的防毒設定檔 corp-av：FortiSandbox 從 analytics-suspicious 改成 inline；「FortiSandbox」卡片打開 inline 掃描 (inline-scan)。CLI：config antivirus profile → edit "corp-av" → set fortisandbox-mode inline；config system fortisandbox → set inline-scan enable。',
    ],
    solve(s) {
      typeFg(s, 'fg', ['config application list', 'edit "block-doh"', 'config entries', 'edit 1', 'set application 47816', 'set action block', 'next', 'end', 'next', 'end',
        'config antivirus profile', 'edit "corp-av"', 'set fortisandbox-mode inline', 'next', 'end',
        'config system fortisandbox', 'set inline-scan enable', 'end',
        'config firewall policy', 'edit 1', 'set ssl-ssh-profile "certificate-inspection"', 'set application-list "block-doh"', 'next', 'end']);
      recompute(s);
    },
    recap: [
      'DNS 過濾只看得到 UDP 53：瀏覽器的 DoH 把查詢包進 HTTPS 就繞過了。用應用程式控管的 DNS.Over.HTTPS（指定應用程式，不要擋整個類別）或政策擋掉 DoH 伺服器，瀏覽器會退回系統的 DNS。',
      '沙箱抓得到病毒碼裡還沒有的檔案。analytics 是事後分析，第一個人照樣中毒；inline 讓檔案等結果出來再放行，要在防毒設定檔與 system fortisandbox 兩邊都打開。',
    ],
  },
];
