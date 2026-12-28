'use strict';

const crypto = require('node:crypto');

const SESSION_COOKIE_NAME = 'mdys_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const MIN_PASSWORD_LENGTH = 8;

const VALID_ROLES = new Set(['ADMIN', 'CONTRIBUTOR', 'VIEWER']);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return 'scrypt:' + salt + ':' + derived;
}

function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;

  const salt = parts[1];
  const expectedHex = parts[2];
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch (_err) {
    return false;
  }
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

async function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + SESSION_TTL_MS).toISOString();

  await db.run(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at)
     VALUES (?, ?, ?, ?)`,
    tokenHash,
    userId,
    createdAt,
    expiresAt
  );

  // Opportunistic cleanup of expired sessions
  await db.run('DELETE FROM sessions WHERE expires_at <= ?', createdAt);

  return { token: token, expiresAt: expiresAt };
}

async function deleteSession(db, token) {
  if (!token) return;
  await db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(token));
}

async function deleteUserSessions(db, userId) {
  await db.run('DELETE FROM sessions WHERE user_id = ?', userId);
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;
  const pairs = cookieHeader.split(';');
  for (let i = 0; i < pairs.length; i += 1) {
    const pair = pairs[i];
    const eqIndex = pair.indexOf('=');
    if (eqIndex === -1) continue;
    const key = pair.slice(0, eqIndex).trim();
    const val = pair.slice(eqIndex + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (_err) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function extractToken(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME] || null;
}

async function getAuthenticatedUser(db, req) {
  const token = extractToken(req);
  if (!token) return null;

  const tokenHash = hashToken(token);
  const row = await db.get(
    `SELECT
      u.id, u.name, u.email, u.role, u.is_active, u.created_at, u.updated_at,
      s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?`,
    tokenHash
  );

  if (!row) return null;
  if (row.expires_at <= new Date().toISOString() || !Number(row.is_active)) {
    await db.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    isActive: Boolean(Number(row.is_active)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    _sessionToken: token
  };
}

function buildSessionCookie(token, maxAgeSeconds, isSecure) {
  const parts = [
    SESSION_COOKIE_NAME + '=' + encodeURIComponent(token || ''),
    'HttpOnly',
    'SameSite=Lax',
    'Path=/'
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  if (typeof maxAgeSeconds === 'number') {
    parts.push('Max-Age=' + Math.max(0, Math.floor(maxAgeSeconds)));
  }
  return parts.join('; ');
}

function hasRole(user, allowedRoles) {
  if (!user) return false;
  return allowedRoles.indexOf(user.role) !== -1;
}

function validateUserCredentials(input, options) {
  const data = input && typeof input === 'object' ? input : {};
  const requireName = Boolean(options && options.requireName);
  const requirePassword = options && options.requirePassword === false ? false : true;
  const errors = {};

  if (requireName) {
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!name) {
      errors.name = 'Full name is required.';
    } else if (name.length > 80) {
      errors.name = 'Name must be 80 characters or fewer.';
    }
  }

  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  if (!email) {
    errors.email = 'Email address is required.';
  } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errors.email = 'Enter a valid email address.';
  }

  if (requirePassword) {
    const password = typeof data.password === 'string' ? data.password : '';
    if (!password) {
      errors.password = 'Password is required.';
    } else if (password.length < MIN_PASSWORD_LENGTH) {
      errors.password = 'Password must be at least ' + MIN_PASSWORD_LENGTH + ' characters.';
    }
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors: errors };
  }

  return {
    valid: true,
    errors: {},
    value: {
      name: requireName ? data.name.trim() : undefined,
      email: email,
      password: requirePassword ? data.password : undefined
    }
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  MIN_PASSWORD_LENGTH,
  VALID_ROLES,
  hashPassword,
  verifyPassword,
  hashToken,
  createSession,
  deleteSession,
  deleteUserSessions,
  parseCookies,
  extractToken,
  getAuthenticatedUser,
  buildSessionCookie,
  hasRole,
  validateUserCredentials
};
