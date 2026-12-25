// 第六章補充：FortiGate 的郵件過濾 —— FortiGuard 的 IP 信譽與釣魚網址、DNSBL、允許清單、tag 與 discard
import { makeDevice as D, makeState, setLine } from '../engine/model.js';
import { fortiSession } from '../engine/fortios.js';
import { recompute, runObjective } from '../engine/sim.js';
import { dev } from './util.js';

const allow = (name, srcIf, dstIf, o = {}) => ({ name, srcIf, dstIf, src: 'any', dst: 'any', service: 'ALL', action: 'accept', nat: false, ...o });
const typeFg = (s, id, lines) => { const F = fortiSession(() => s.devices[id], () => s); for (const l of lines) F.exec(l); };
const PUB = '203.0.113.20', MX = '172.16.1.25';
const SENDERS = {
  supplier: { ip: '198.51.100.25', name: 'mx.supplier.example', domain: 'supplier.example', from: 'ar@supplier.example', subj: '請款單 INV-2026-1128', spam: { rbl: true } },
  pills: { ip: '198.51.100.66', name: 'bulk.pills.example', domain: 'pills.example', from: 'deal@pills.example', subj: 'Cheap meds 90% off', spam: { fsip: true, rbl: true, url: 'pills-shop.example', urlKind: 'spam' } },
  relay: { ip: '198.51.100.77', name: 'mx.open-relay.example', domain: 'open-relay.example', from: 'winner@open-relay.example', subj: '恭喜中獎，請回覆您的帳戶資料', spam: { rbl: true } },
  school: { ip: '198.51.100.120', name: 'mail.school.example', domain: 'school.example', from: 'it-support@school.example', subj: '【重要】您的信箱即將停用，請立即驗證', spam: { url: 'login.micr0soft-verify.example', urlKind: 'phish' } },
  vendor: { ip: '198.51.100.140', name: 'news.vendor.example', domain: 'vendor.example', from: 'news@vendor.example', subj: '十二月產品更新', spam: null },
};
const send = (s, k) => runObjective(s, { type: 'mail', from: 'inet', to: 'amy@corp.com.tw', via: SENDERS[k].domain });
/** 這封信有沒有「乾淨地」進到信箱：沒被丟、也沒被標記 */
const clean = (r) => r.ok && !r.tagged;
const caught = (k, what) => ({
  type: 'check', label: `${what}沒有乾淨地進到 Amy 的信箱（丟掉或標記都算）`,
  test(s) { const r = send(s, k); return !clean(r) || `${SENDERS[k].from} 的「${SENDERS[k].subj}」原封不動地進了信箱：${(r.log || []).map((l) => l.text).filter((t) => /郵件過濾/.test(t)).pop() || '路上沒有郵件過濾'}`; },
});
const delivered = (k, what) => ({
  type: 'check', label: `${what}照常送達、沒有被標記`,
  test(s) { const r = send(s, k); return clean(r) || (r.tagged ? `${SENDERS[k].from} 的信被標記成垃圾信：${r.tagged.why}` : `${SENDERS[k].from} 的信沒有送達：${r.reason || (r.log || []).map((l) => l.text).pop()}`); },
});

export const LEVELS108 = [
  {
    id: 'l215', chapter: 6, title: '垃圾信過濾開了，釣魚信照樣進來、廠商的請款單卻不見了', subtitle: 'FortiGate 的郵件過濾：IP 信譽、釣魚網址、DNSBL、允許清單、tag 與 discard', tags: ['郵件過濾', '釣魚', 'NGFW', 'FortiGate', 'SMTP'],
    brief: `公司的郵件伺服器在 DMZ，外面寄來的信經過 FortiGate（VIP 轉 TCP 25）。上個月開了郵件過濾：FortiGuard 的寄件 IP 信譽與 DNSBL 黑名單，判定是垃圾信就丟掉。結果：一封「信箱即將停用，請立即驗證」的釣魚信照樣進了 Amy 的信箱（從一所學校被盜用的帳號寄來，IP 乾淨）；供應商說請款單寄了三次，會計一封都沒收到，對方也沒收到退信。主管要求：判定的信不要直接丟，加上標記讓收件人自己判斷；黑名單的保護不能拿掉。`,
    given: [
      ['HQ-FW', `wan1 203.0.113.18/29 · dmz 172.16.1.0/24；VIP ${PUB}:25 → ${MX}:25；政策「收信」（wan1 → dmz）掛了郵件過濾 corp-mail`],
      ['corp-mail', 'spam-filtering enable、options spamfsip spamrbl（FortiGuard 的 IP 信譽、DNSBL）、SMTP 的動作 discard'],
      ['郵件伺服器', `${MX} · corp.com.tw · 信箱 amy、ken`],
      ['寄進來的信', 'supplier.example 的請款單（他們的郵件主機和別人共用 IP，被列進 DNSBL）、pills.example 的廣告、open-relay.example 的詐騙、school.example 的釣魚信、vendor.example 的電子報'],
    ],
    learn: [
      { t: '郵件過濾看什麼', d: 'FortiGate 在 SMTP 經過時檢查：寄件主機的 IP 信譽（FortiGuard 的資料庫，spamfsip）、信裡的連結是不是已知的垃圾信網址（spamfsurl）或釣魚網址（spamfsphish）、寄件主機是不是列在 DNSBL 黑名單上（spamrbl），以及自己維護的允許 / 封鎖清單（spambal）。釣魚信常常從被盜用的正常帳號寄出，IP 乾淨：只看 IP 信譽擋不住，要檢查信裡的連結。' },
      { t: 'tag 還是 discard', d: 'discard 直接把信丟掉：收件人看不到、寄件人也收不到退信，誤判的信就這樣憑空消失。tag 在主旨加上標記（例如 [SPAM]）照樣送達，收件人或郵件伺服器的規則可以把它移到垃圾郵件匣。剛開始用、還在調整的時候用 tag 比較安全。' },
      { t: '誤判與允許清單', d: 'DNSBL 列的是 IP：和別人共用寄件主機（雲端的郵件服務、虛擬主機）的正常公司，可能因為鄰居亂寄而被列進去。不要因此把 DNSBL 整個關掉（它擋得住很多 FortiGuard 還沒收錄的垃圾信），而是把確定沒問題的寄件者加進允許清單：config emailfilter block-allow-list 裡 *@supplier.example 的 action clear，設定檔 set spam-bwl-table 指向它，options 加上 spambal。clear 的信不再做其他檢查。' },
      { t: '寄件者的位址可以假冒', d: '允許清單比對的是信封上的寄件者，誰都可以寫 ar@supplier.example。實務上要搭配 SPF / DKIM / DMARC（收件伺服器驗證寄件主機有沒有被授權），允許清單只放真的需要的、範圍越小越好。' },
    ],
    setup() {
      const inet = setLine(D('internet', 'inet', { name: '網際網路', pos: [0, -9.5] }), 'line1', { type: 'static', gw: '203.0.113.17', mask: '255.255.255.248', assign: '203.0.113.18' });
      for (const x of Object.values(SENDERS)) {
        inet.inet.hosts.push({ ip: x.ip, name: x.name, services: [{ proto: 'tcp', port: 25 }], mail: { domain: x.domain, users: [x.from.split('@')[0]], subj: x.subj, ...(x.spam ? { spam: x.spam } : {}) } });
        inet.inet.dns[x.name] = x.ip;
        (inet.inet.mx ||= {})[x.domain] = x.name;
      }
      inet.inet.dns['mail.corp.com.tw'] = PUB;
      inet.inet.mx['corp.com.tw'] = 'mail.corp.com.tw';
      const s = makeState([
        inet,
        D('fg60f', 'fw', {
          name: 'HQ-FW', pos: [0, -4],
          init(d) {
            const g = (x) => d.ifaces.find((i) => i.id === x);
            Object.assign(g('wan1'), { ip: '203.0.113.18', mask: '255.255.255.248', gateway: '203.0.113.17', ping: false });
            Object.assign(g('internal'), { ip: '192.168.1.1', mask: '255.255.255.0' });
            Object.assign(g('dmz'), { ip: '172.16.1.1', mask: '255.255.255.0' });
            d.ef = { 'corp-mail': { on: true, opts: ['spamfsip', 'spamrbl'], action: 'discard' } };
            d.portForwards.push({ name: 'MAIL-25', proto: 'tcp', port: '25', toIp: MX, toPort: '', extIp: PUB });
            d.policies.push(allow('員工上網', 'internal', 'wan1', { nat: true }), allow('員工收發信', 'internal', 'dmz', { dst: MX }),
              allow('DMZ 寄信與查 DNS', 'dmz', 'wan1', { nat: true, service: 'SMTP,DNS' }),
              allow('收信', 'wan1', 'dmz', { dst: MX, service: 'SMTP', utm: true, ssl: 'no-inspection', ef: 'corp-mail' }));
          },
        }),
        D('tower', 'mx', { name: '郵件伺服器', pos: [6, -1], ip: MX, gw: '172.16.1.1', dns: '8.8.8.8', services: [{ proto: 'tcp', port: 25, name: 'SMTP' }, { proto: 'tcp', port: 587, name: 'SMTP submission' }], init(d) { d.mail = { domain: 'corp.com.tw', users: ['amy', 'ken'], boxes: {} }; } }),
        D('pc', 'amy', { name: 'Amy 的電腦', pos: [-5, 2], ip: '192.168.1.21', gw: '192.168.1.1', dns: '8.8.8.8', init(d) { d.mailClient = { addr: 'amy@corp.com.tw', server: MX, port: 587 }; } }),
      ], [['inet:line1', 'fw:wan1'], ['fw:dmz', 'mx:eth0'], ['amy:eth0', 'fw:1']]);
      recompute(s);
      return s;
    },
    objectives: [
      caught('school', '學校被盜用的帳號寄來的釣魚信'),
      caught('pills', 'pills.example 的廣告信'),
      caught('relay', 'open-relay.example 的詐騙信（只列在 DNSBL 上）'),
      delivered('supplier', '供應商的請款單'),
      delivered('vendor', '廠商的電子報'),
      {
        type: 'check', label: '判定成垃圾信的不直接丟掉：加上標記照樣送達 (tag)',
        test(s) {
          const p = dev(s, 'fw').policies.find((x) => x.name === '收信'), prof = p && p.ef && (dev(s, 'fw').ef || {})[p.ef];
          if (!prof) return '政策「收信」沒有郵件過濾';
          return (prof.action || 'discard') === 'tag' || `郵件過濾「${p.ef}」的動作是 ${prof.action || 'discard'}：誤判的信會直接消失，收件人與寄件人都不知道`;
        },
      },
      {
        type: 'check', label: '郵件過濾仍然檢查 DNSBL（沒有因為一封誤判就關掉）',
        test(s) {
          const p = dev(s, 'fw').policies.find((x) => x.name === '收信'), prof = p && p.ef && (dev(s, 'fw').ef || {})[p.ef];
          return !!(prof && prof.on && (prof.opts || []).includes('spamrbl')) || '郵件過濾沒有檢查 DNSBL (spamrbl) 了：open-relay.example 這種 FortiGuard 還沒收錄的，下次換個網域就進來了。誤判的寄件者加進允許清單就好';
        },
      },
    ],
    hints: [
      '郵件伺服器的「郵件伺服器」分頁看 Amy 的信箱；對每一封按測試，看 HQ-FW 的郵件過濾說了什麼：釣魚信「沒有命中任何檢查」（信裡有 login.micr0soft-verify.example，可是沒有檢查釣魚網址）；請款單是寄件主機 198.51.100.25 列在 DNSBL 上，被丟掉。',
      'HQ-FW →「安全設定檔」→ 郵件過濾 corp-mail：勾「FortiGuard 的釣魚網址 (spamfsphish)」；SMTP 的動作改成 tag（標記 [SPAM]）。',
      '不要拿掉 DNSBL（open-relay.example 只有它擋得到）。「郵件的允許 / 封鎖清單」新增清單，加入 *@supplier.example、動作 clear；corp-mail 選這個清單並勾「自己的允許 / 封鎖清單 (spambal)」。',
      'CLI：config emailfilter block-allow-list → edit 1 → set name "partners" → config entries → edit 1 → set type email → set email-pattern "*@supplier.example" → set action clear …；config emailfilter profile → edit "corp-mail" → set options spamfsip spamfsphish spamrbl spambal → set spam-bwl-table 1 → config smtp → set action tag → set tag-msg "[SPAM]"。',
    ],
    solve(s) {
      typeFg(s, 'fw', ['config emailfilter block-allow-list', 'edit 1', 'set name "partners"', 'config entries', 'edit 1', 'set type email', 'set email-pattern "*@supplier.example"', 'set action clear', 'next', 'end', 'next', 'end',
        'config emailfilter profile', 'edit "corp-mail"', 'set options spamfsip spamfsphish spamrbl spambal', 'set spam-bwl-table 1', 'config smtp', 'set action tag', 'set tag-msg "[SPAM]"', 'end', 'next', 'end']);
      recompute(s);
    },
    recap: [
      '釣魚信常常從被盜用的正常帳號寄出：IP 信譽擋不住，要檢查信裡的連結（spamfsphish、spamfsurl）。',
      'discard 讓誤判的信憑空消失；先用 tag。DNSBL 誤判的正常寄件者加進允許清單（clear），不要把整個 DNSBL 關掉。允許清單比對的是可以假冒的寄件者，範圍越小越好，搭配 SPF / DKIM / DMARC。',
    ],
  },
];
