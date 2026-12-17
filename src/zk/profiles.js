// Device profiles: what kind of terminal the server claims to be.
// Attendance software decides which commands and record layouts to use from these answers.

const common = {
  caps: { users: 3000, fingers: 3000, records: 100000, faces: 0 },
  pinWidth: 9,
  dataChunkUdp: 1024, // bytes of table data per UDP packet
  // Tables up to this size are sent straight back in the reply to DATA_WRRQ (as CMD_DATA) instead of being
  // prepared for DATA_RDY reads. The attendance program's SDK never reads a prepared buffer over TCP, so TCP
  // always sends directly; UDP does so when it fits in one packet.
  directDataMaxTcp: 64 * 1024 * 1024,
  directDataMaxUdp: 1024,
};

export const PROFILES = {
  // Color-screen (TFT) terminal with extended records. This matches the terminal in the
  // customer's database: every downloaded punch had the extended format (UserExtFmt = 1).
  tft: {
    ...common,
    description: 'Color-screen terminal, extended 40-byte records (default)',
    firmware: 'Ver 6.60 Apr 13 2016',
    attlogFormat: 40,
    userFormat: 72,
    options: {
      '~Platform': 'ZEM560_TFT',
      '~ZKFPVersion': '10',
      '~OEMVendor': 'ZKTeco Inc.',
      '~ProductTime': '2016-04-13 10:00:00',
      '~ExtendFmt': '1',
      '~UserExtFmt': '1',
      '~IsOnlyRFMachine': '0',
      '~PIN2Width': '9',
      '~MaxUserCount': '30',
      '~MaxAttLogCount': '10',
      '~MaxFingerCount': '30',
      '~SSR': '1',
      '~DeviceID': '1',
      ExtendOPLog: '1',
      WorkCode: '0',
      FaceFunOn: '0',
      FPVersion: '10',
      BuildVersion: '1.0',
      Language: '69',
    },
  },

  // Older black-and-white terminal with 16-byte records and numeric user ids.
  bw: {
    ...common,
    description: 'Black-and-white terminal, 16-byte records',
    firmware: 'Ver 6.21 Nov 19 2008',
    attlogFormat: 16,
    userFormat: 28,
    pinWidth: 5,
    options: {
      '~Platform': 'ZEM510',
      '~ZKFPVersion': '9',
      '~OEMVendor': 'ZKTeco Inc.',
      '~ExtendFmt': '0',
      '~UserExtFmt': '0',
      '~IsOnlyRFMachine': '0',
      '~PIN2Width': '5',
      '~SSR': '0',
      '~DeviceID': '1',
      WorkCode: '0',
      FaceFunOn: '0',
      FPVersion: '9',
    },
  },

  // Oldest firmware: 8-byte records holding only the device-internal uid.
  legacy: {
    ...common,
    description: 'Oldest firmware, 8-byte records',
    firmware: 'Ver 6.0 Jan 1 2006',
    attlogFormat: 8,
    userFormat: 28,
    pinWidth: 5,
    options: {
      '~Platform': 'ZEM100',
      '~ZKFPVersion': '9',
      '~ExtendFmt': '0',
      '~UserExtFmt': '0',
      '~SSR': '0',
      '~DeviceID': '1',
    },
  },
};

// profile + overrides from config.json -> the final device description
export function resolveProfile(deviceConfig = {}) {
  const name = deviceConfig.profile ?? 'tft';
  const base = PROFILES[name];
  if (!base) throw new Error(`unknown profile "${name}". Known: ${Object.keys(PROFILES).join(', ')}`);
  const o = deviceConfig.overrides ?? {};
  const profile = {
    ...base,
    ...o,
    name,
    caps: { ...base.caps, ...(o.caps ?? {}) },
    options: { ...base.options, ...(o.options ?? {}) },
  };
  // Identity always comes from the device config.
  profile.options['~SerialNumber'] = deviceConfig.serialNumber ?? 'ZKB0000000001';
  profile.options['~DeviceName'] = deviceConfig.deviceName ?? 'Mobile Attendance';
  if (deviceConfig.machineNumber != null) profile.options['~DeviceID'] = String(deviceConfig.machineNumber);
  return profile;
}
