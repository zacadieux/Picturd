const crypto = require('crypto');
const { db } = require('./db');

const SESSION_DAYS = 30;
// The phone app signs in once and keeps backing up in the background, so its token lasts a year
// and is renewed while the app keeps using it.
const DEVICE_DAYS = 365;
const DEVICE_PREFIX = 'Picturd app: ';
const COOKIE = 'picturd_session';

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`;
}
// Checked against when the username doesn't exist, so a sign-in takes as long either way.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));
function verifyPassword(pw, stored) {
  const [alg, N, salt, hash] = String(stored || DUMMY_HASH).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), expected.length, { N: +N, r: 8, p: 1 });
  return crypto.timingSafeEqual(got, expected);
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createSession(res, req, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, user_agent) VALUES (?, ?, ?, ?)')
    .run(sha(token), userId, expires.toISOString(), String(req.headers['user-agent'] || '').slice(0, 300) || null);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, expires, path: '/' });
}
/** A token for the phone app. Sent as "Authorization: Bearer <token>" (or as the session cookie in its web view). */
function createDeviceToken(userId, deviceName) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + DEVICE_DAYS * 864e5);
  const name = String(deviceName || 'Android').replace(/[\x00-\x1f]/g, '').trim().slice(0, 80) || 'Android';
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, user_agent) VALUES (?, ?, ?, ?)')
    .run(sha(token), userId, expires.toISOString(), DEVICE_PREFIX + name);
  return { token, expires_at: expires.toISOString() };
}
/** Sign a user out everywhere except the session making this request. */
function destroyOtherSessions(req, userId) {
  const token = readCookie(req);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(userId, token ? sha(token) : '');
}
/** This user's signed-in devices. id is a short prefix of the token hash (never the token). */
function listSessions(req, userId) {
  const token = readCookie(req), mine = token ? sha(token) : '';
  return db.prepare('SELECT token_hash, created_at, expires_at, user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC')
    .all(userId, new Date().toISOString())
    .map((s) => ({ id: s.token_hash.slice(0, 16), created_at: s.created_at, expires_at: s.expires_at, user_agent: s.user_agent, current: s.token_hash === mine }));
}
function destroySessionById(userId, id) {
  if (!/^[0-9a-f]{16}$/.test(String(id))) return 0;
  return db.prepare("DELETE FROM sessions WHERE user_id = ? AND substr(token_hash, 1, 16) = ?").run(userId, id).changes;
}
const pruneSessions = () => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
function destroySession(req, res) {
  const token = readCookie(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  res.clearCookie(COOKIE, { path: '/' });
}
// The session token: the app's Authorization header, else the browser's cookie.
function readCookie(req) {
  const b = /^Bearer\s+([A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization || '');
  if (b) return b[1];
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie || '');
  return m ? decodeURIComponent(m[1]) : null;
}

const sessionUser = db.prepare(`SELECT u.*, s.expires_at AS session_expires_at, s.user_agent AS session_agent FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`);
const renewSession = db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?');
function loadUser(req, res, next) {
  const token = readCookie(req);
  req.user = token ? sessionUser.get(sha(token), new Date().toISOString()) || null : null;
  // App tokens slide: once one is more than a day old, push its expiry a year out again.
  if (req.user?.session_agent?.startsWith(DEVICE_PREFIX) && Date.parse(req.user.session_expires_at) < Date.now() + (DEVICE_DAYS - 1) * 864e5) {
    renewSession.run(new Date(Date.now() + DEVICE_DAYS * 864e5).toISOString(), sha(token));
  }
  next();
}
function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required' });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Admins only' });
  next();
}

// Block cross-site state changes: browsers send Origin on POST/PATCH/DELETE.
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  let host = null;
  try { host = origin && new URL(origin).host; } catch {}
  if (origin && host !== req.headers.host) return res.status(403).json({ error: 'Cross-origin request blocked' });
  next();
}

// Simple in-memory limiter for sign-in attempts: 10 per 15 minutes per IP.
const attempts = new Map();
function loginLimiter(req, res, next) {
  const now = Date.now(), key = req.ip;
  const a = attempts.get(key);
  if (a && a.reset > now && a.count >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  if (!a || a.reset <= now) attempts.set(key, { count: 0, reset: now + 15 * 60e3 });
  if (attempts.size > 10000) for (const [k, v] of attempts) if (v.reset <= now) attempts.delete(k);
  req.countAttempt = () => attempts.get(key).count++;
  req.clearAttempts = () => attempts.delete(key);
  next();
}

function publicUser(u) {
  if (!u) return null;
  let settings = {};
  try { settings = JSON.parse(u.settings || '{}'); } catch {}
  return { id: u.id, username: u.username, display_name: u.display_name, is_admin: !!u.is_admin, color: u.color, settings, created_at: u.created_at };
}

module.exports = { hashPassword, verifyPassword, createSession, createDeviceToken, destroySession, destroyOtherSessions, pruneSessions, listSessions, destroySessionById, loadUser, requireUser, requireAdmin, sameOrigin, loginLimiter, publicUser };
