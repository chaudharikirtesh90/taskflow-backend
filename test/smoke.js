require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const jwt = require('jsonwebtoken');
const app = require('../src/server.js');

const server = app.listen(0, async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = `${base}/api/v1`;
  let passed = 0;
  const check = (label, condition) => {
    assert.ok(condition, label);
    passed += 1;
    console.log(`PASS ${label}`);
  };
  const request = (method, path, options = {}) => fetch(api + path, {
    method,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  try {
    let response = await fetch(base + '/healthz');
    const health = await response.json();
    check('health endpoint responds without authentication', response.status === 200 && health.status === 'ok');
    check('security headers are present and X-Powered-By is absent', response.headers.get('x-content-type-options') === 'nosniff' && !response.headers.has('x-powered-by'));

    response = await request('GET', '/openapi.json');
    const spec = await response.json();
    const operationCount = Object.values(spec.paths).reduce((n, path) => n + Object.keys(path).length, 0);
    check('OpenAPI endpoint is valid and lists 45 API operations', response.status === 200 && operationCount === 45);
    response = await fetch(api + '/docs/');
    check('Swagger UI is served locally', response.status === 200 && (await response.text()).includes('swagger-ui'));

    const protectedPaths = [
      ['GET', '/users'], ['GET', '/projects'], ['GET', '/dashboard'], ['GET', '/notifications'],
      ['GET', '/approvals'], ['GET', '/activity'], ['GET', '/webhooks'],
    ];
    for (const [method, path] of protectedPaths) {
      response = await request(method, path);
      check(`unauthenticated ${method} ${path} is rejected`, response.status === 401);
    }

    response = await request('GET', '/projects', { headers: { Authorization: 'Bearer malformed' } });
    check('malformed JWT is rejected before database access', response.status === 401);
    const payload = Buffer.from(JSON.stringify({ sub: '507f1f77bcf86cd799439011', tv: 0 })).toString('base64url');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${payload}.`;
    response = await request('GET', '/projects', { headers: { Authorization: `Bearer ${none}` } });
    check('alg=none JWT is rejected', response.status === 401);
    const wrongSecret = jwt.sign({ sub: '507f1f77bcf86cd799439011', tv: 0, sid: '507f1f77bcf86cd799439012' }, 'x'.repeat(48));
    response = await request('GET', '/projects', { headers: { Authorization: `Bearer ${wrongSecret}` } });
    check('wrong-secret JWT is rejected', response.status === 401);
    const hs512 = jwt.sign({ sub: '507f1f77bcf86cd799439011', tv: 0, sid: '507f1f77bcf86cd799439012' }, process.env.JWT_SECRET, { algorithm: 'HS512' });
    response = await request('GET', '/projects', { headers: { Authorization: `Bearer ${hs512}` } });
    check('non-HS256 JWT is rejected', response.status === 401);

    response = await request('POST', '/auth/register', { body: { name: 'A', email: 'bad-email', password: 'short', organizationCode: 'invalid' } });
    check('registration validation rejects invalid input', response.status === 422);
    response = await request('POST', '/auth/login', { body: { email: { $ne: null }, password: { $ne: null } } });
    check('NoSQL operator login payload is rejected', response.status === 422);
    response = await request('POST', '/auth/login', { body: { email: 'nobody@invalid.local', password: 'X'.repeat(73) } });
    check('password over bcrypt byte limit is rejected', response.status === 422);

    response = await fetch(api + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{bad json' });
    const malformed = await response.json();
    check('malformed JSON gets a generic 400 response', response.status === 400 && malformed.message === 'Malformed request body');
    response = await fetch(api + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'nobody@invalid.local', password: 'x'.repeat(120000) }) });
    check('JSON request body over 100 KB is rejected', response.status === 413);
    const compressed = zlib.gzipSync(Buffer.from(JSON.stringify({ email: 'nobody@invalid.local', password: 'PracticePass123' })));
    response = await fetch(api + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, body: compressed });
    check('compressed request bodies are rejected before parsing', response.status === 415);

    response = await fetch(base + '/healthz', { headers: { Origin: 'https://evil.example' } });
    check('unapproved CORS origin receives 403 without allow-origin', response.status === 403 && !response.headers.has('access-control-allow-origin'));
    response = await fetch(base + '/healthz', { headers: { Origin: 'http://localhost:5173' } });
    check('configured CORS origin is echoed exactly', response.headers.get('access-control-allow-origin') === 'http://localhost:5173');

    const attempts = [];
    for (let i = 0; i < 12; i += 1) {
      const item = await request('POST', '/auth/register', { body: { name: 'x', email: 'invalid', password: 'x', organizationCode: 'x' } });
      attempts.push(item.status);
    }
    check('authentication rate limit returns 429', attempts.includes(429));
    console.log(`\n${passed} smoke checks passed.`);
  } catch (error) {
    console.error('\nSMOKE TEST FAILED:', error.message);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});
