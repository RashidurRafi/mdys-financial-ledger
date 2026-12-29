'use strict';

const { URL } = require('node:url');

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

function sendJson(res, status, payload, extraHeaders) {
  const body = JSON.stringify(payload);
  const headers = Object.assign(
    {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': Buffer.byteLength(body)
    },
    extraHeaders || {}
  );
  res.writeHead(status, headers);
  res.end(body);
}

function sendError(res, status, message, fields) {
  const payload = { error: message };
  if (fields && Object.keys(fields).length > 0) {
    payload.fields = fields;
  }
  sendJson(res, status, payload);
}

function sendCsv(res, filename, csvContent) {
  const safeName = String(filename || 'mdys-ledger.csv').replace(/[^a-zA-Z0-9._-]/g, '_');
  const body = '\uFEFF' + csvContent;
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + safeName + '"',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise(function (resolve, reject) {
    let total = 0;
    const chunks = [];
    req.on('data', function (chunk) {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('INVALID_JSON'));
          return;
        }
        resolve(parsed);
      } catch (_err) {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function isSecureRequest(req) {
  const protoHeader = req.headers['x-forwarded-proto'];
  if (typeof protoHeader === 'string' && protoHeader.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  return Boolean(req.socket && req.socket.encrypted);
}

function getRequestHost(req) {
  const fwdHost = req.headers['x-forwarded-host'];
  if (typeof fwdHost === 'string' && fwdHost.trim()) {
    return fwdHost.split(',')[0].trim();
  }
  return req.headers.host || '';
}

function isSameOriginMutationAllowed(req) {
  const method = req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser clients (curl/tests)
  const expectedHost = getRequestHost(req);
  if (!expectedHost) return false;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host === expectedHost;
  } catch (_err) {
    return false;
  }
}

module.exports = {
  sendJson,
  sendError,
  sendCsv,
  readJsonBody,
  isSecureRequest,
  getRequestHost,
  isSameOriginMutationAllowed
};
