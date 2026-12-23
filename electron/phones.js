/* Phones and tablets that may use Kinoir: pairing, what they may do and for how long.
   Only a fingerprint of each phone's pass is kept; the pass itself lives in its cookie. */
const crypto = require('node:crypto');

const DAY = 24 * 60 * 60 * 1000;
const KEEP = { day: DAY, month: 30 * DAY, forever: Infinity };
const COOKIE_DAYS = { day: 1, month: 30, forever: 400 };      // browsers cap a cookie at 400 days
const ABILITIES = ['control', 'watch', 'ask'];
const WRONG_CODES = 5;

const pass = () => crypto.randomBytes(24).toString('base64url');
const digits = () => String(crypto.randomInt(1e6)).padStart(6, '0');
const fingerprint = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(fingerprint(a)), Buffer.from(fingerprint(b)));

function deviceName(userAgent = '') {
  for (const [pattern, name] of [[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android.*Mobile/, 'Android phone'],
    [/Android/, 'Android tablet'], [/Macintosh/, 'Mac or iPad'], [/Windows/, 'Windows PC']])
    if (pattern.test(userAgent)) return name;
  return 'Another device';
}

/* saved: { enabled, keep, can, devices } from the last run; save(data) stores it again. */
function phones(saved = {}, save = () => {}, now = Date.now) {
  const data = {
    enabled: Boolean(saved.enabled),
    keep: Object.hasOwn(KEEP, saved.keep) ? saved.keep : 'month',
    can: Object.fromEntries(ABILITIES.map(name => [name, saved.can?.[name] !== false])),
    devices: (Array.isArray(saved.devices) ? saved.devices : []).filter(device => device?.id && device.hash)
  };
  const active = new Map();
  let link = pass(), code = digits(), wrong = 0, lockUntil = 0, expiry = now() + 300000;
  const store = () => save(data);
  const renew = () => { link = pass(); code = digits(); wrong = 0; expiry = now() + 300000; };
  const fresh = device => now() - device.seen < KEEP[data.keep];
  const cookie = token => `kinoir_air=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_DAYS[data.keep] * 86400}`;

  return {
    get enabled() { return data.enabled; },
    can: ability => data.can[ability],
    /* The phone a cookie belongs to, or null. */
    find(token) {
      if (!data.enabled || !token) return null;
      const hash = fingerprint(token);
      const device = data.devices.find(entry => entry.hash === hash);
      if (!device || !fresh(device)) return null;
      if (now() - device.seen > 60000) { device.seen = now(); store(); }
      active.set(device.id, now());
      return device;
    },
    /* The long link in the QR code, or the six digits typed by hand. Gives a cookie, or null. */
    pair(secret, userAgent) {
      const typed = /^\d{6}$/.test(secret);
      if (now() >= expiry) renew();
      if (typed && now() < lockUntil) return null;
      if (!data.enabled || !same(secret, typed ? code : link)) {
        if (data.enabled && typed && ++wrong >= WRONG_CODES) { renew(); lockUntil = now() + 30000; }
        return null;
      }
      const token = pass();
      data.devices = [...data.devices.filter(fresh), { id: crypto.randomUUID(), name: deviceName(userAgent),
        hash: fingerprint(token), paired: now(), seen: now() }];
      renew();                              // a link or code works once
      store();
      return cookie(token);
    },
    forget(id) { active.delete(id); data.devices = data.devices.filter(device => device.id !== id); store(); },
    set({ enabled, keep, can } = {}) {
      if (typeof enabled === 'boolean' && enabled !== data.enabled) { data.enabled = enabled; renew(); }
      if (Object.hasOwn(KEEP, keep)) data.keep = keep;
      for (const name of ABILITIES) if (typeof can?.[name] === 'boolean') data.can[name] = can[name];
      store();
    },
    status() {
      if (now() >= expiry) renew();
      return {
        locked: now() < lockUntil, enabled: data.enabled, keep: data.keep, can: { ...data.can }, code, link,
        devices: data.devices.filter(fresh).map(({ id, name, seen, paired }) =>
          ({ id, name, seen, paired, connected: active.has(id) && now() - active.get(id) < 15000 }))
      };
    }
  };
}

module.exports = { phones };
