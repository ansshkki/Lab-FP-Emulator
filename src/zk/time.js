// ZK devices store time as one u32 counting seconds in a calendar where every month has 31 days:
//   ((year % 100) * 12 * 31 + (month - 1) * 31 + day - 1) * 86400 + (h * 60 + m) * 60 + s
// Times are the device's local wall-clock time, with no time zone.

export function encodeZkTime({ year, month, day, hour, minute, second }) {
  return (
    ((year % 100) * 12 * 31 + (month - 1) * 31 + (day - 1)) * 86400 +
    (hour * 60 + minute) * 60 +
    second
  );
}

export function decodeZkTime(t) {
  const second = t % 60;
  t = Math.floor(t / 60);
  const minute = t % 60;
  t = Math.floor(t / 60);
  const hour = t % 24;
  t = Math.floor(t / 24);
  const day = (t % 31) + 1;
  t = Math.floor(t / 31);
  const month = (t % 12) + 1;
  t = Math.floor(t / 12);
  const year = t + 2000;
  return { year, month, day, hour, minute, second };
}

// "YYYY-MM-DD HH:MM:SS" <-> parts
export function parseLocal(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(str.trim());
  if (!m) throw new Error(`bad time "${str}", expected YYYY-MM-DD HH:MM:SS`);
  return {
    year: +m[1],
    month: +m[2],
    day: +m[3],
    hour: +m[4],
    minute: +m[5],
    second: +(m[6] ?? 0),
  };
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function formatLocal(p) {
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

export function nowLocal(date = new Date()) {
  return formatLocal({
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    hour: date.getHours(),
    minute: date.getMinutes(),
    second: date.getSeconds(),
  });
}
