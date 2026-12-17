// Admin password (scrypt hash in the settings table) and login sessions (in memory).
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

const SESSION_MS = 12 * 60 * 60 * 1000;

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  if (!stored) return false;
  const [kind, saltB64, hashB64] = stored.split('$');
  if (kind !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length);
  return timingSafeEqual(actual, expected);
}

export class AdminSessions {
  constructor() {
    this.sessions = new Map(); // token -> expiry ms
  }

  create() {
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(token, Date.now() + SESSION_MS);
    return token;
  }

  valid(token) {
    const exp = token && this.sessions.get(token);
    if (!exp) return false;
    if (exp < Date.now()) {
      this.sessions.delete(token);
      return false;
    }
    return true;
  }

  end(token) {
    this.sessions.delete(token);
  }
}

// Counts failures per key (an IP address) in a sliding window.
export class FailureLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.fails = new Map();
  }

  blocked(key) {
    const list = (this.fails.get(key) ?? []).filter((t) => t > Date.now() - this.windowMs);
    this.fails.set(key, list);
    return list.length >= this.max;
  }

  fail(key) {
    const list = this.fails.get(key) ?? [];
    list.push(Date.now());
    this.fails.set(key, list);
  }
}
