'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { sendError } = require('./http.js');

const PUBLIC_ROOT = path.resolve(__dirname, '..', 'public');
const SHARED_ROOT = path.resolve(__dirname, '..', 'shared');

const STATIC_FILES = new Map([
  ['/', { root: PUBLIC_ROOT, file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { root: PUBLIC_ROOT, file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { root: PUBLIC_ROOT, file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { root: PUBLIC_ROOT, file: 'app.js', type: 'application/javascript; charset=utf-8' }],
  ['/finance.js', { root: SHARED_ROOT, file: 'finance.js', type: 'application/javascript; charset=utf-8' }]
]);

function handleStatic(req, res, parsedUrl) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method not allowed.');
    return;
  }

  const entry = STATIC_FILES.get(parsedUrl.pathname);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const fullPath = path.join(entry.root, entry.file);
  fs.readFile(fullPath, function (err, content) {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Failed to load asset');
      return;
    }
    res.writeHead(200, {
      'Content-Type': entry.type,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': content.length
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(content);
    }
  });
}

module.exports = {
  STATIC_FILES,
  handleStatic
};
