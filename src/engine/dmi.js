// 主機的硬體身分：/sys/class/dmi/id 的 SMBIOS 資料（systemd-hostnamed、hostnamectl 讀的就是這些）、/etc/machine-id 與這一次開機的 boot_id。
// udev 的 60-dmi-id.rules 把 sys_vendor / product_name 放進 ID_VENDOR / ID_MODEL；20-dmi-id.hwdb 對 Lenovo 改用 product_version 當型號、把 LENOVO 寫成 Lenovo。
// chassis_type 是 SMBIOS 3.5 的 7.4.1：hostnamed 只認得幾種，機架式 (0x17) 不在裡面，要再看 ACPI 的 PM profile（4 = Enterprise Server）。
// 每一台的序號、UUID、machine-id 照設備算（同一台每次都一樣）；BIOS 的版本與日期照各家的寫法挑的合理值。
import { CATALOG } from './model.js';
import { hash } from './sim/core.js';

// [sys_vendor, product_name, product_version, chassis_type, ACPI PM profile, bios_vendor, bios_version, bios_date (MM/DD/YYYY), 序號的樣子]
const DELL = (pn, ct, ver, date) => ['Dell Inc.', pn, '', ct, ct === 0x17 ? 4 : 1, 'Dell Inc.', ver, date, 'dell'];
const LENOVO = (pn, pv, ver, date) => ['LENOVO', pn, pv, 0x0A, 2, 'LENOVO', ver, date, 'lenovo'];
const CISCO = (pn, ct, ver, date) => ['Cisco Systems Inc', pn, '', ct, 4, 'Cisco Systems, Inc.', ver, date, 'cisco'];
const TABLE = {
  pc: DELL('OptiPlex 7010', 0x03, '1.17.1', '05/14/2024'),
  laptop: LENOVO('21AHCTO1WW', 'ThinkPad T14 Gen 3', 'R1YET60W (1.37 )', '03/18/2024'),
  laptop7: LENOVO('21NSCTO1WW', 'ThinkPad X1 Carbon Gen 13', 'N4BET27W (1.12 )', '07/22/2025'),
  laptop6e: LENOVO('21MLCTO1WW', 'ThinkPad T14 Gen 5', 'R2LET35W (1.16 )', '06/05/2024'),
  laptopold: ['Acer', 'Aspire A515-54', 'V1.17', 0x0A, 2, 'Insyde Corp.', 'V1.17', '01/08/2021', 'acer'],
  // 直立式的 PowerEdge 在 SMBIOS 裡是 Tower (0x07)：hostnamed 照表把它當成 desktop
  tower: DELL('PowerEdge T150', 0x07, '1.12.1', '06/11/2024'),
  rack1u: DELL('PowerEdge R650', 0x17, '1.13.2', '04/16/2024'),
  gpusrv: DELL('PowerEdge XE8640', 0x17, '1.4.4', '05/02/2024'),
  gpusrv8: DELL('PowerEdge XE9680', 0x17, '1.6.4', '04/25/2024'),
  fcsrv: DELL('PowerEdge R760', 0x17, '1.6.6', '03/28/2024'),
  stornode: DELL('PowerScale F710', 0x17, '1.7.2', '02/20/2024'),
  fsa1000f: ['Fortinet', 'FSA-1000F', '', 0x17, 4, 'American Megatrends Inc.', '5.27', '09/14/2022', 'fortinet'],
  ndnode: CISCO('ND-NODE-L4', 0x17, 'C225M6.4.3.2c.0.0623231041', '06/23/2023'),
  apic: CISCO('APIC-SERVER-M3', 0x17, 'C220M5.4.2.3d.0.0822231518', '08/22/2023'),
  ucsb200: CISCO('UCSB-B200-M6', 0x1C, 'B200M6.4.3.2b.0.1203231108', '12/03/2023'),
  ucsx210c: CISCO('UCSX-210C-M7', 0x1C, 'X210M7.4.3.3a.0.0223241035', '02/23/2024'),
  ucsc220: CISCO('UCSC-C220-M7S', 0x17, 'C220M7.4.3.3e.0.0228240957', '02/28/2024'),
  nas: ['Synology Inc.', 'DS224+', '', 0x03, 1, 'INSYDE Corp.', 'M.212', '10/18/2022', 'syno'],
  // ESXi 8 的 EFI 虛擬機器（硬體版本 20）
  vm: ['VMware, Inc.', 'VMware20,1', 'None', 0x01, 0, 'VMware, Inc.', 'VMW201.00V.21805430.B64.2305221830', '05/22/2023', 'vmware'],
};
const SHAPE = { pc: 'pc', laptop: 'laptop', tower: 'tower', rack1u: 'rack1u', vm: 'vm', nas: 'nas' };

/** 照 hash 挑的字：Dell 的服務編號不用母音與容易看錯的字 */
/** FNV-1a 的低位元不夠亂：再過一次 murmur3 的 fmix32 */
const mix = (s) => { let h = hash(s); h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return h >>> 0; };
const pick = (seed, n, abc) => Array.from({ length: n }, (_, i) => abc[mix(`${seed}|${i}`) % abc.length]).join('');
const hex = (seed, n) => Array.from({ length: Math.ceil(n / 8) }, (_, i) => mix(`${seed}|h${i}`).toString(16).padStart(8, '0')).join('').slice(0, n);
/** RFC 4122 第 4 版（亂數）的 128 位元：sd_id128_randomize 與核心的 boot_id 都是這樣 */
const v4 = (seed) => { const h = hex(seed, 32).split(''); h[12] = '4'; h[16] = '89ab'[parseInt(h[16], 16) & 3]; return h.join(''); };
const dashed = (x) => `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;

/**
 * 這台的 /sys/class/dmi/id：{ sysVendor, productName, productVersion, chassisType, pmProfile, biosVendor, biosVersion, biosDate, serial, uuid（有連字號）,
 * vendor / model（udev 的 ID_VENDOR_FROM_DATABASE 或 ID_VENDOR、ID_MODEL），virt（systemd-detect-virt） }
 */
export function dmiOf(dev) {
  const c = CATALOG[dev.model] || {};
  const row = TABLE[dev.model] || TABLE[SHAPE[c.shape]] || (c.vm ? TABLE.vm : [c.vendor || 'To Be Filled By O.E.M.', c.title || 'To Be Filled By O.E.M.', '', 0x03, 1, 'American Megatrends International, LLC.', '1.0', '01/01/2024', 'generic']);
  const [sysVendor, productName, productVersion, chassisType, pmProfile, biosVendor, biosVersion, biosDate, kind] = row;
  const seed = `${dev.id}|${dev.model}|dmi`;
  let serial, uuid;
  if (kind === 'vmware') {
    // VMware 的序號是 UUID 的 16 個位元組（前三段是小端序）
    const b = hex(seed, 32).match(/../g), u = [...b.slice(0, 4).reverse(), ...b.slice(4, 6).reverse(), ...b.slice(6, 8).reverse(), ...b.slice(8)].join('');
    serial = `VMware-${b.slice(0, 8).join(' ')}-${b.slice(8).join(' ')}`;
    uuid = dashed(u);
  } else if (kind === 'dell') {
    // Dell 的服務編號（7 個字）也編在 UUID 裡：4c4c4544 是 "DELL"
    serial = pick(seed, 7, '0123456789BCDFGHJKLMNPQRSTVWXYZ');
    const t = [...serial].map((ch) => ch.charCodeAt(0).toString(16));
    uuid = `4c4c4544-00${t[0]}-${t[1]}10-80${t[2]}-${t[3]}c0${t[4]}4f${t[5]}${t[6]}`;
  } else {
    serial = kind === 'lenovo' ? 'PF' + pick(seed, 6, '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ') : kind === 'cisco' ? 'WZP' + pick(seed, 8, '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ') : pick(seed, 12, '0123456789ABCDEFGHJKLMNPQRSTUVWXYZ');
    uuid = dashed(v4(seed));
  }
  const lenovo = sysVendor === 'LENOVO';
  return {
    sysVendor, productName, productVersion, chassisType, pmProfile, biosVendor, biosVersion, biosDate, serial, uuid,
    vendor: lenovo ? 'Lenovo' : sysVendor, model: lenovo ? productVersion : productName, virt: kind === 'vmware' ? 'vmware' : null,
    // 主機板：Dell 是 6 個字的料號（0 開頭）、VMware 是 440BX，其他的和產品名稱一樣
    boardName: kind === 'dell' ? '0' + pick(`${dev.model}|board`, 5, '0123456789CDFGHJKMNPRTVWXY') : kind === 'vmware' ? '440BX Desktop Reference Platform' : productName,
  };
}

/** systemd-hostnamed 的 fallback_chassis()：虛擬機器是 vm；DMI 的 chassis_type 只認得幾種，其他的看 ACPI 的 PM profile */
export function chassisOf(dmi) {
  if (dmi.virt) return 'vm';
  const t = dmi.chassisType;
  if ([0x03, 0x04, 0x06, 0x07, 0x0D, 0x23, 0x24].includes(t)) return 'desktop';
  if ([0x08, 0x09, 0x0A, 0x0E].includes(t)) return 'laptop';
  if (t === 0x0B) return 'handset';
  if ([0x11, 0x1C, 0x1D].includes(t)) return 'server';
  if (t === 0x1E) return 'tablet';
  if (t === 0x1F || t === 0x20) return 'convertible';
  if (t === 0x21 || t === 0x22) return 'embedded';
  const p = dmi.pmProfile;
  if ([1, 3, 6].includes(p)) return 'desktop';
  if (p === 2) return 'laptop';
  if ([4, 5, 7].includes(p)) return 'server';
  if (p === 8) return 'tablet';
  return null;
}

/** /etc/machine-id：安裝時產生一次（32 個十六進位字，第 4 版 UUID 的格式） */
export const machineIdOf = (dev) => v4(`${dev.id}|${dev.model}|${dev.name}|machine-id`);
/** /proc/sys/kernel/random/boot_id：每次開機核心重新產生（hostnamectl 印成沒有連字號的樣子） */
export const bootIdOf = (state, dev) => bootIdAt(dev, ((state && state.dyn && state.dyn.clk && state.dyn.clk[dev.id]) || {}).boot ?? 'install');
/** 某一次開機的 boot_id（key 是那次開機的 clk.boot；journal 列出以前的每一次開機） */
export const bootIdAt = (dev, key) => v4(`${dev.id}|boot|${key}`);
export { dashed as uuidDashed };
