// Command numbers of the ZKTeco "standalone" protocol, as reverse-engineered by
// open-source clients (pyzk, node-zklib). ZKTeco has never published the full list.

export const CMD = {
  DB_RRQ: 7,
  USER_WRQ: 8,
  USERTEMP_RRQ: 9,
  USERTEMP_WRQ: 10,
  OPTIONS_RRQ: 11,
  OPTIONS_WRQ: 12,
  ATTLOG_RRQ: 13,
  CLEAR_DATA: 14,
  CLEAR_ATTLOG: 15,
  DELETE_USER: 18,
  DELETE_USERTEMP: 19,
  CLEAR_ADMIN: 20,
  USERGRP_RRQ: 21,
  USERGRP_WRQ: 22,
  USERTZ_RRQ: 23,
  USERTZ_WRQ: 24,
  GRPTZ_RRQ: 25,
  GRPTZ_WRQ: 26,
  TZ_RRQ: 27,
  TZ_WRQ: 28,
  ULG_RRQ: 29,
  ULG_WRQ: 30,
  UNLOCK: 31,
  CLEAR_ACC: 32,
  CLEAR_OPLOG: 33,
  OPLOG_RRQ: 34,
  GET_FREE_SIZES: 50,
  ENABLE_CLOCK: 57,
  STARTVERIFY: 60,
  STARTENROLL: 61,
  CANCELCAPTURE: 62,
  STATE_RRQ: 64,
  WRITE_LCD: 66,
  CLEAR_LCD: 67,
  GET_PINWIDTH: 69,
  SMS_WRQ: 70,
  SMS_RRQ: 71,
  DELETE_SMS: 72,
  UDATA_WRQ: 73,
  DELETE_UDATA: 74,
  DOORSTATE_RRQ: 75,
  WRITE_MIFARE: 76,
  EMPTY_MIFARE: 78,
  GET_USERTEMP: 88,
  SAVE_USERTEMPS: 110,
  DEL_USER_TEMP: 134,
  GET_TIME: 201,
  SET_TIME: 202,
  REG_EVENT: 500,
  CONNECT: 1000,
  EXIT: 1001,
  ENABLEDEVICE: 1002,
  DISABLEDEVICE: 1003,
  RESTART: 1004,
  POWEROFF: 1005,
  SLEEP: 1006,
  RESUME: 1007,
  CAPTUREFINGER: 1009,
  TEST_TEMP: 1011,
  CAPTUREIMAGE: 1012,
  REFRESHDATA: 1013,
  REFRESHOPTION: 1014,
  TESTVOICE: 1017,
  GET_VERSION: 1100,
  CHANGE_SPEED: 1101,
  AUTH: 1102,
  PREPARE_DATA: 1500,
  DATA: 1501,
  FREE_DATA: 1502,
  DATA_WRRQ: 1503, // "prepare buffer": the device builds a table in memory
  DATA_RDY: 1504, // "read buffer": the client reads a chunk of it
  ACK_OK: 2000,
  ACK_ERROR: 2001,
  ACK_DATA: 2002,
  ACK_RETRY: 2003,
  ACK_REPEAT: 2004,
  ACK_UNAUTH: 2005,
  ACK_UNKNOWN: 0xffff,
  ACK_ERROR_CMD: 0xfffd,
  ACK_ERROR_INIT: 0xfffc,
  ACK_ERROR_DATA: 0xfffb,
};

// Table codes ("fct") used with DATA_WRRQ / USERTEMP_RRQ / DB_RRQ.
export const FCT = {
  ATTLOG: 1,
  FINGERTMP: 2,
  OPLOG: 4,
  USER: 5,
  SMS: 6,
  UDATA: 7,
  WORKCODE: 8,
};

const NAMES = new Map(Object.entries(CMD).map(([k, v]) => [v, k]));

export function cmdName(code) {
  return NAMES.get(code) ?? `UNKNOWN_${code}`;
}

export function isKnownCommand(code) {
  return NAMES.has(code);
}

// Attendance states (the "in/out" key pressed on a terminal).
export const STATE = {
  CHECK_IN: 0,
  CHECK_OUT: 1,
  BREAK_OUT: 2,
  BREAK_IN: 3,
  OT_IN: 4,
  OT_OUT: 5,
};

// Verify modes as stored by attendance software (VERIFYCODE).
export const VERIFY = {
  PASSWORD: 0,
  FINGERPRINT: 1,
  CARD: 2,
  FACE: 15,
};
