/**
 * 時區：Ubuntu 24.04 的 /usr/share/zoneinfo（tzdata 2024a）裡常用的那些區域，與 glibc 2.39 對 TZ 環境變數的解讀（tzset）。
 *   zone(name)  → 區域物件 { id, at(ms) → { name（縮寫，%Z）, off（與 UTC 差幾小時）, dst } }；沒有這個區域回傳 null
 *   tzEnv(text) → TZ=text 時 glibc 用的區域：空字串是 Universal（UTC）、開頭的 : 不管；先找 zoneinfo 檔，
 *                 再照 POSIX 的寫法（EST5EDT、UTC-8、<+08>-8、CET-1CEST,M3.5.0,M10.5.0/3）；都不是：縮寫是開頭的字母（至少 3 個，不然是空的）、UTC
 *   zoneNames() → timedatectl list-timezones：tzdata.zi 的 Zone 與 Link，加上 UTC，排序
 * 每一條規則都照 tzdata 2024a 的原文（2026 年還有效的那幾條）
 */
const H = 3600000;
const daysIn = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const dow = (y, m, d) => new Date(Date.UTC(y, m, d)).getUTCDay();
/** 那個月第一個 >= d 的星期 wd（Sun>=8 之類） */
const onOrAfter = (y, m, d, wd) => d + ((wd - dow(y, m, d) + 7) % 7);
/** 那個月最後一個星期 wd（lastSun 之類） */
const lastOf = (y, m, wd) => { const L = daysIn(y, m); return L - ((dow(y, m, L) - wd + 7) % 7); };
const day = (y, m, d) => Date.UTC(y, m, d);

/**
 * 夏令時間的規則：那一年開始與結束的那一刻（UTC 毫秒）。std 是標準時間（小時）。
 * 南半球（AN、NZ）是年底開始、隔年年初結束：south: true
 */
const RULES = {
  // Rule EU 1981 max - Mar lastSun 1:00u 1:00 S ／ Rule EU 1996 max - Oct lastSun 1:00u 0 -
  EU: { start: (y) => day(y, 2, lastOf(y, 2, 0)) + H, end: (y) => day(y, 9, lastOf(y, 9, 0)) + H },
  // Rule US 2007 max - Mar Sun>=8 2:00 1:00 D ／ Rule US 2007 max - Nov Sun>=1 2:00 0 S（時間是當地的時鐘）；Canada 2007 年起和 US 一樣
  US: { start: (y, std) => day(y, 2, onOrAfter(y, 2, 8, 0)) + 2 * H - std * H, end: (y, std) => day(y, 10, onOrAfter(y, 10, 1, 0)) + 2 * H - (std + 1) * H },
  // Rule AN / AV / AS 2008 max - Oct Sun>=1 2:00s 1:00 D ／ Apr Sun>=1 2:00s 0 S（s：標準時間）
  AN: { south: true, start: (y, std) => day(y, 9, onOrAfter(y, 9, 1, 0)) + 2 * H - std * H, end: (y, std) => day(y, 3, onOrAfter(y, 3, 1, 0)) + 2 * H - std * H },
  // Rule NZ 2007 max - Sep lastSun 2:00s 1:00 D ／ Rule NZ 2008 max - Apr Sun>=1 2:00s 0 S
  NZ: { south: true, start: (y, std) => day(y, 8, lastOf(y, 8, 0)) + 2 * H - std * H, end: (y, std) => day(y, 3, onOrAfter(y, 3, 1, 0)) + 2 * H - std * H },
  // Rule Egypt 2023 max - Apr lastFri 0:00 1:00 S ／ Rule Egypt 2023 max - Oct lastThu 24:00 0 -（當地的時鐘）
  Egypt: { start: (y, std) => day(y, 3, lastOf(y, 3, 5)) - std * H, end: (y, std) => day(y, 9, lastOf(y, 9, 4)) + 24 * H - (std + 1) * H },
};

// [標準時間（小時）, 縮寫（有夏令時間的是 [標準, 夏令]）, 規則]
const ZONES = {
  'Etc/UTC': [0, 'UTC'], 'Etc/GMT': [0, 'GMT'],
  'Asia/Taipei': [8, 'CST'], 'Asia/Shanghai': [8, 'CST'], 'Asia/Hong_Kong': [8, 'HKT'], 'Asia/Singapore': [8, '+08'], 'Asia/Manila': [8, 'PST'],
  'Asia/Tokyo': [9, 'JST'], 'Asia/Seoul': [9, 'KST'], 'Asia/Kolkata': [5.5, 'IST'], 'Asia/Jakarta': [7, 'WIB'], 'Asia/Bangkok': [7, '+07'],
  'Asia/Dhaka': [6, '+06'], 'Asia/Dubai': [4, '+04'],
  // Europe/Dublin 是「冬天的負夏令時間」：冬天 GMT、夏天 IST（+01），看起來和 EU 規則一樣
  'Europe/London': [0, ['GMT', 'BST'], 'EU'], 'Europe/Dublin': [0, ['GMT', 'IST'], 'EU'], 'Europe/Lisbon': [0, ['WET', 'WEST'], 'EU'],
  'Europe/Paris': [1, ['CET', 'CEST'], 'EU'], 'Europe/Berlin': [1, ['CET', 'CEST'], 'EU'], 'Europe/Rome': [1, ['CET', 'CEST'], 'EU'],
  'Europe/Kyiv': [2, ['EET', 'EEST'], 'EU'], 'Europe/Istanbul': [3, '+03'], 'Europe/Moscow': [3, 'MSK'],
  'America/New_York': [-5, ['EST', 'EDT'], 'US'], 'America/Toronto': [-5, ['EST', 'EDT'], 'US'], 'America/Chicago': [-6, ['CST', 'CDT'], 'US'],
  'America/Denver': [-7, ['MST', 'MDT'], 'US'], 'America/Phoenix': [-7, 'MST'], 'America/Los_Angeles': [-8, ['PST', 'PDT'], 'US'],
  'America/Vancouver': [-8, ['PST', 'PDT'], 'US'], 'America/Sao_Paulo': [-3, '-03'],
  EST5EDT: [-5, ['EST', 'EDT'], 'US'], CST6CDT: [-6, ['CST', 'CDT'], 'US'], MST7MDT: [-7, ['MST', 'MDT'], 'US'], PST8PDT: [-8, ['PST', 'PDT'], 'US'],
  'Australia/Sydney': [10, ['AEST', 'AEDT'], 'AN'], 'Australia/Melbourne': [10, ['AEST', 'AEDT'], 'AN'], 'Australia/Brisbane': [10, 'AEST'],
  'Australia/Adelaide': [9.5, ['ACST', 'ACDT'], 'AN'], 'Australia/Perth': [8, 'AWST'], 'Pacific/Auckland': [12, ['NZST', 'NZDT'], 'NZ'],
  'Africa/Cairo': [2, ['EET', 'EEST'], 'Egypt'], 'Africa/Johannesburg': [2, 'SAST'], 'Africa/Lagos': [1, 'WAT'], 'Africa/Nairobi': [3, 'EAT'],
};
// tzdata 的 backward 與 etcetera 裡的 Link
const LINKS = {
  UTC: 'Etc/UTC', Universal: 'Etc/UTC', Zulu: 'Etc/UTC', 'Etc/Universal': 'Etc/UTC', 'Etc/Zulu': 'Etc/UTC', GMT: 'Etc/GMT',
  ROC: 'Asia/Taipei', Hongkong: 'Asia/Hong_Kong', Singapore: 'Asia/Singapore', 'Asia/Kuala_Lumpur': 'Asia/Singapore', Japan: 'Asia/Tokyo', ROK: 'Asia/Seoul',
  'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Muscat': 'Asia/Dubai', 'Asia/Phnom_Penh': 'Asia/Bangkok', 'Asia/Dacca': 'Asia/Dhaka',
  Eire: 'Europe/Dublin', Portugal: 'Europe/Lisbon', 'Europe/Monaco': 'Europe/Paris', 'Arctic/Longyearbyen': 'Europe/Berlin', 'Europe/San_Marino': 'Europe/Rome',
  'Europe/Vatican': 'Europe/Rome', 'Europe/Kiev': 'Europe/Kyiv', Turkey: 'Europe/Istanbul', 'Asia/Istanbul': 'Europe/Istanbul', 'W-SU': 'Europe/Moscow',
  'US/Arizona': 'America/Phoenix', 'Canada/Eastern': 'America/Toronto', 'Canada/Pacific': 'America/Vancouver', 'Brazil/East': 'America/Sao_Paulo',
  'Australia/Victoria': 'Australia/Melbourne', 'Australia/South': 'Australia/Adelaide', 'Australia/Queensland': 'Australia/Brisbane', 'Australia/West': 'Australia/Perth',
  Egypt: 'Africa/Cairo', 'Africa/Maseru': 'Africa/Johannesburg', 'Africa/Addis_Ababa': 'Africa/Nairobi',
};

/** 那一刻在不在夏令時間（rule 是 RULES 的一個；std 是標準時間） */
function inDst(rule, std, ms) {
  const y = new Date(ms + std * H).getUTCFullYear();
  const a = rule.start(y, std), b = rule.end(y, std);
  return rule.south ? ms >= a || ms < b : ms >= a && ms < b;
}

const made = new Map();
/** zoneinfo 裡的區域（名稱照 tzdata：Asia/Taipei、Japan、UTC …）；沒有回傳 null */
export function zone(name) {
  let id = String(name ?? '').replace(/^\/usr\/share\/zoneinfo\//, '');
  if (LINKS[id]) id = LINKS[id];
  const z = ZONES[id];
  if (!z) return null;
  if (made.has(id)) return made.get(id);
  const [std, abbr, rn] = z, rule = rn && RULES[rn];
  const o = {
    id,
    at(ms) {
      const dst = !!rule && inDst(rule, std, ms);
      return { name: Array.isArray(abbr) ? abbr[dst ? 1 : 0] : abbr, off: std + (dst ? 1 : 0), dst };
    },
  };
  made.set(id, o);
  return o;
}

/** timedatectl list-timezones：Zone 與 Link 的名稱，加上 UTC（systemd 的 get_timezones） */
export const zoneNames = () => [...new Set([...Object.keys(ZONES), ...Object.keys(LINKS), 'UTC'])].sort();

/** systemd 的 verify_timezone：UTC 一定可以；只能有英文字母、數字與 - _ + /，不能 / 開頭、不能 // 或 / 結尾；檔案要在 */
export const zoneValid = (name) => name === 'UTC' || (/^[A-Za-z0-9_+/-]+$/.test(name) && !/^\/|\/\/|\/$/.test(name) && !!zone(name));

const fixed = (name, off) => ({ id: name, at: () => ({ name, off, dst: false }) });

/**
 * glibc 的 POSIX TZ：std offset [dst [offset] [,start[/time],end[/time]]]。offset 的正負號和 UTC±hh 相反（UTC-8 是 +08:00）。
 * 沒有給規則時用 posixrules（America/New_York）的 US 規則。回傳區域物件
 */
function posixTz(text) {
  let s = text;
  const name = () => {
    let m = /^[A-Za-z]+/.exec(s);
    if (m && m[0].length >= 3) { s = s.slice(m[0].length); return m[0]; }
    m = /^<([A-Za-z0-9+-]*)>/.exec(s);
    if (m && m[1].length >= 3) { s = s.slice(m[0].length); return m[1]; }
    return null;
  };
  const offset = () => {
    const m = /^([+-]?)(\d{1,2})(?::(\d{1,2})(?::(\d{1,2}))?)?/.exec(s);
    if (!m) return null;
    s = s.slice(m[0].length);
    const v = +m[2] + (+m[3] || 0) / 60 + (+m[4] || 0) / 3600;
    return m[1] === '-' ? v : -v;
  };
  const std = name();
  if (std == null) return fixed('', 0);
  const so = offset();
  if (so == null) return fixed(std, 0); // 名稱留著、offset 是 0
  if (!s) return fixed(std, so);
  const dst = name();
  if (dst == null) return fixed(std, so);
  let dOff = so + 1;
  if (s && s[0] !== ',') { const v = offset(); if (v != null) dOff = v; }
  // 規則：Mm.w.d（第 w 個星期 d，5 是最後一個）、Jn（1–365，不算 2 月 29 日）、n（0–365）；/time 預設 2:00
  const rule = (txt) => {
    const m = /^(?:M(\d{1,2})\.(\d)\.(\d)|J(\d{1,3})|(\d{1,3}))(?:\/([+-]?\d{1,3})(?::(\d{1,2})(?::(\d{1,2}))?)?)?$/.exec(txt);
    if (!m) return null;
    const t = m[6] != null ? (m[6][0] === '-' ? -1 : 1) * (Math.abs(+m[6]) + (+m[7] || 0) / 60 + (+m[8] || 0) / 3600) : 2;
    return (y) => {
      let d;
      if (m[1]) {
        const mo = +m[1] - 1, w = +m[2], wd = +m[3];
        d = w === 5 ? day(y, mo, lastOf(y, mo, wd)) : day(y, mo, onOrAfter(y, mo, 1, wd) + 7 * (w - 1));
      } else if (m[4]) {
        const n = +m[4], leap = daysIn(y, 1) === 29;
        d = day(y, 0, 1) + (n - 1 + (leap && n >= 60 ? 1 : 0)) * 86400000;
      } else d = day(y, 0, 1) + +m[5] * 86400000;
      return d + t * H;
    };
  };
  let a = rule('M3.2.0'), b = rule('M11.1.0');
  if (s[0] === ',') {
    const parts = s.slice(1).split(',');
    if (parts.length !== 2 || !(a = rule(parts[0])) || !(b = rule(parts[1]))) return fixed(std, so);
  }
  return {
    id: text,
    at(ms) {
      // 開始的時間是標準時間的時鐘，結束的是夏令時間的時鐘
      const y = new Date(ms + so * H).getUTCFullYear(), st = a(y) - so * H, en = b(y) - dOff * H;
      const on = st < en ? ms >= st && ms < en : ms >= st || ms < en;
      return on ? { name: dst, off: dOff, dst: true } : { name: std, off: so, dst: false };
    },
  };
}

/** TZ 環境變數 → 區域物件（glibc tzset 的順序） */
export function tzEnv(text) {
  let s = String(text ?? '');
  if (s === '') s = 'Universal';
  if (s[0] === ':') s = s.slice(1);
  return zone(s) || posixTz(s);
}

/** timedatectl 的 Time zone 那一行：Asia/Taipei (CST, +0800) */
export function zoneLine(id, ms) {
  const z = zone(id) || zone('Etc/UTC'), t = z.at(ms), a = Math.abs(t.off), h = Math.floor(a), m = Math.round((a - h) * 60);
  return `${id} (${t.name}, ${t.off < 0 ? '-' : '+'}${String(h).padStart(2, '0')}${String(m).padStart(2, '0')})`;
}
