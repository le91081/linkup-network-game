// Linux 的 iw：無線網卡連在哪一台基地台、頻段與頻道寬度、訊號、連線速率（Wi-Fi 7 的 MLO 列出每一條）
export const IW_HELP = '  iw dev wlan0 link       無線網卡連在哪一台基地台：頻率、訊號、連線速率與頻道寬度（Wi-Fi 7 的 MLO 每一條各列一段）';

const FREQ = { '2.4GHz': (ch) => 2407 + 5 * ch, '5GHz': (ch) => 5000 + 5 * ch, '6GHz': (ch) => 5950 + 5 * ch };
const tierOf = (rssi) => (rssi > -52 ? 0 : rssi > -62 ? 1 : 2);
/** 連線速率的那一段文字：照頻段與寬度用 HT / VHT / HE / EHT 的寫法 */
function bitrate(band, rate, width, rssi, old) {
  const t = tierOf(rssi), r = (+rate).toFixed(1);
  if (old) return `${r} MBit/s`;
  if (band === '2.4GHz') return `${r} MBit/s MCS ${rate >= 144 ? 15 : 7} short GI`;
  if (band === '5GHz') return `${r} MBit/s VHT-MCS ${[9, 7, 4][t]} ${width || 80}MHz short GI VHT-NSS 2`;
  if (width === 320) return `${r} MBit/s 320MHz EHT-MCS ${[13, 9, 5][t]} EHT-NSS 2 EHT-GI 0`;
  return `${r} MBit/s ${width || 160}MHz HE-MCS ${[11, 7, 4][t]} HE-NSS 2 HE-GI 0 HE-DCM 0`;
}
const macOf = (ap) => ((ap.ifaces.find((x) => x.rt && x.rt.mac) || { rt: {} }).rt.mac || '02:00:00:00:00:00');
/** 每個頻段的 BSSID：基地台的 MAC 最後一個位元組照頻段加一點（實際的基地台也是這樣配） */
const bssid = (ap, band, idx = 0) => {
  const p = macOf(ap).split(':');
  p[5] = ((parseInt(p[5], 16) + { '2.4GHz': 1, '5GHz': 2, '6GHz': 3 }[band] * 16 + idx) & 255).toString(16).padStart(2, '0');
  return p.join(':');
};

export function iwCmd(state, dev, args, print) {
  if (args[0] !== 'dev' || !args[1] || args[2] !== 'link') {
    if (args[0] === 'dev' && !args[1]) {
      for (const i of dev.ifaces.filter((x) => x.bind.t === 'wlan')) {
        const a = i.rt && i.rt.assoc;
        print('phy#0', 'pre'); print(`\tInterface ${i.id}`, 'pre'); print(`\t\taddr ${i.rt.mac || '-'}`, 'pre'); print('\t\ttype managed', 'pre');
        if (a) print(`\t\tssid ${a.ssid}`, 'pre');
      }
      return;
    }
    print('用法：iw dev（列出無線網卡）| iw dev wlan0 link', 'warn');
    return;
  }
  const i = dev.ifaces.find((x) => x.id === args[1] || x.label === args[1]);
  if (!i) { print(`command failed: No such device (-19)`, 'bad'); return; }
  if (i.bind.t !== 'wlan') { print('command failed: Operation not supported (-95)', 'bad'); print(`  ↳ ${i.id} 是有線的網卡：看它用 ethtool ${i.id}`, 'hint'); return; }
  const a = i.rt && i.rt.assoc, ap = a && state.devices[a.ap];
  if (!a || !ap) { print('Not connected.', 'pre'); if (i.rt && i.rt.note) print('  ↳ ' + i.rt.note, 'hint'); return; }
  const links = a.mlo ? a.mlo.links : [{ band: a.band, rate: a.rate, width: a.width }];
  print(`Connected to ${a.mlo ? macOf(ap) : bssid(ap, a.band, a.idx || 0)} (on ${i.id})`, 'pre');
  print(`\tSSID: ${a.ssid}`, 'pre');
  const chs = { '2.4GHz': +(ap.rt && ap.rt.rrm ? ap.rt.rrm.ch24 : ap.wifi.ch24) || 1, '5GHz': (ap.rt && ap.rt.dfs && ap.rt.dfs.to) || +(ap.rt && ap.rt.rrm ? ap.rt.rrm.ch5 : ap.wifi.ch5) || 36, '6GHz': +ap.wifi.ch6 || 37 };
  links.forEach((l, n) => {
    const ind = a.mlo ? '\t\t' : '\t', rssi = l.band === '5GHz' && a.mlo ? a.rssi5 : a.rssi;
    if (a.mlo) print(`\tLink ${n} BSSID ${bssid(ap, l.band, a.idx || 0)}`, 'pre');
    print(`${ind}freq: ${FREQ[l.band](l.band === a.band ? a.ch || chs[l.band] : chs[l.band]).toFixed(1)}`, 'pre');
    print(`${ind}signal: ${rssi} dBm`, rssi >= -67 ? 'pre' : 'warn');
    const br = bitrate(l.band, l.rate, l.width, rssi, a.old);
    print(`${ind}rx bitrate: ${br}`, 'pre');
    print(`${ind}tx bitrate: ${br}`, 'pre');
  });
  if (a.mlo) print(`  ↳ MLO：${links.map((l) => `${l.band === '6GHz' ? '6' : '5'} GHz ${l.rate} Mbps`).join(' ＋ ')}，合計 ${a.rate} Mbps`, 'hint');
  else if (a.noMlo) print(`  ↳ 只有一條（${a.band}）：${a.noMlo}`, 'hint');
  if (a.noisy) print('  ↳ 這個頻道有別的基地台在干擾：連線速率只剩一半', 'hint');
  if (a.prefer24) print(`  ↳ 這張網卡只看訊號強度挑頻段：2.4 GHz 的訊號不比 5 GHz 差（2.4 GHz ${a.rssi}、5 GHz ${a.rssi5} dBm）就連 2.4 GHz；基地台打開 band steering 才會把它推到 5 GHz`, 'hint');
}
