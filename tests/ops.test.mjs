// Contract tests for api/ops.js: the PIN gate, the lockout, and input checks.
// Supabase is stubbed, so these run with no credentials and no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HANDLER = new URL('../api/ops.js', import.meta.url).pathname;
const ID = '11111111-2222-4333-8444-555555555555';

function mockRes() {
  const r = { code: 0, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
}

function loadHandler(env = {}) {
  const base = {
    SUPABASE_URL: 'https://x.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    OPS_PIN: '482913',
    OPS_SESSION_SECRET: undefined,
  };
  Object.assign(process.env, base, env);
  for (const [k, v] of Object.entries({ ...base, ...env })) if (v === undefined) delete process.env[k];
  delete require.cache[require.resolve(HANDLER)];
  return require(HANDLER);
}

// failedAttempts: what the lockout count query returns.
function stubFetch(calls, { failedAttempts = 0, missingTable = false } = {}) {
  globalThis.fetch = async (url, opt) => {
    const u = String(url);
    calls.push({ url: u, method: opt?.method || 'GET', body: opt?.body ? JSON.parse(opt.body) : null, headers: opt?.headers || {} });
    if (u.includes('/ops_login_attempts?')) {
      if (missingTable) return new Response(JSON.stringify({ code: '42P01', message: 'relation "ops_login_attempts" does not exist' }), { status: 404 });
      return new Response('[]', { status: 200, headers: { 'content-range': `*/${failedAttempts}` } });
    }
    if (u.includes('/ops_login_attempts')) return new Response('', { status: 201 });
    if (opt?.method === 'PATCH') return new Response(JSON.stringify([{ id: ID }]), { status: 200 });
    if (u.includes('content-range')) return new Response('[]', { status: 200 });
    return new Response(JSON.stringify([]), { status: 200, headers: { 'content-range': '0-0/0' } });
  };
}

const json = { 'content-type': 'application/json' };

async function call(handler, { action, method = 'GET', body, cookie, query = {}, headers = {} }) {
  const res = mockRes();
  await handler({
    method,
    body,
    query: { action, ...query },
    headers: { ...(method === 'POST' ? json : {}), ...(cookie ? { cookie } : {}), ...headers },
  }, res);
  return res;
}

async function loginCookie(handler) {
  stubFetch([]);
  const res = await call(handler, { action: 'login', method: 'POST', body: { pin: '482913' } });
  assert.equal(res.code, 200);
  return res.headers['Set-Cookie'].split(';')[0];
}

test('status reports PIN length and signed-out state', async () => {
  const res = await call(loadHandler(), { action: 'status' });
  assert.equal(res.code, 200);
  assert.equal(res.body.authed, false);
  assert.equal(res.body.pin_length, 6);
});

test('data actions need the PIN cookie', async () => {
  const calls = [];
  stubFetch(calls);
  const handler = loadHandler();
  for (const action of ['summary', 'inquiries', 'clients', 'sessions']) {
    const res = await call(handler, { action });
    assert.equal(res.code, 401, action);
  }
  const res = await call(handler, { action: 'inquiry-status', method: 'POST', body: { id: ID, status: 'replied' } });
  assert.equal(res.code, 401);
  assert.equal(calls.length, 0, 'nothing reaches the database');
});

test('wrong PIN is refused and logged', async () => {
  const calls = [];
  stubFetch(calls);
  const res = await call(loadHandler(), { action: 'login', method: 'POST', body: { pin: '000000' } });
  assert.equal(res.code, 401);
  assert.equal(res.headers['Set-Cookie'], undefined);
  const logged = calls.find((c) => c.method === 'POST' && c.url.endsWith('/ops_login_attempts'));
  assert.equal(logged.body.ok, false);
});

test('right PIN sets an HttpOnly cookie that then works', async () => {
  const handler = loadHandler();
  const cookie = await loginCookie(handler);
  const res = mockRes();
  // status reads the same cookie
  const st = await call(handler, { action: 'status', cookie });
  assert.equal(st.body.authed, true);
  stubFetch([]);
  const s = await call(handler, { action: 'sessions', cookie });
  assert.equal(s.code, 200, JSON.stringify(s.body));
  void res;
});

test('cookie is HttpOnly, Secure, SameSite=Strict, 12 hours', async () => {
  stubFetch([]);
  const res = await call(loadHandler(), { action: 'login', method: 'POST', body: { pin: '482913' } });
  const c = res.headers['Set-Cookie'];
  assert.match(c, /HttpOnly/);
  assert.match(c, /Secure/);
  assert.match(c, /SameSite=Strict/);
  assert.match(c, /Max-Age=43200/);
});

test('a tampered or expired cookie is refused', async () => {
  const handler = loadHandler();
  const cookie = await loginCookie(handler);
  const [name, value] = cookie.split('=');
  const [exp, mac] = value.split('.');
  const later = `${name}=${Number(exp) + 1000}.${mac}`;
  assert.equal((await call(handler, { action: 'status', cookie: later })).body.authed, false);
  assert.equal((await call(handler, { action: 'status', cookie: `${name}=1.${mac}` })).body.authed, false);
});

test('changing the PIN signs every device out', async () => {
  const cookie = await loginCookie(loadHandler());
  const res = await call(loadHandler({ OPS_PIN: '771122' }), { action: 'status', cookie });
  assert.equal(res.body.authed, false);
});

test('locks out after too many wrong PINs, even for the right one', async () => {
  const calls = [];
  stubFetch(calls, { failedAttempts: 10 });
  const res = await call(loadHandler(), { action: 'login', method: 'POST', body: { pin: '482913' } });
  assert.equal(res.code, 429);
  assert.equal(res.headers['Set-Cookie'], undefined);
});

test('refuses to log in if the attempts table is missing', async () => {
  stubFetch([], { missingTable: true });
  const err = console.error; console.error = () => {};
  try {
    const res = await call(loadHandler(), { action: 'login', method: 'POST', body: { pin: '482913' } });
    assert.equal(res.code, 503);
    assert.match(res.body.error, /migration 0005/);
  } finally { console.error = err; }
});

test('refuses to run with a missing or weak OPS_PIN', async () => {
  for (const pin of [undefined, '12', 'abcd']) {
    stubFetch([]);
    const res = await call(loadHandler({ OPS_PIN: pin }), { action: 'login', method: 'POST', body: { pin: '12' } });
    assert.equal(res.code, 503, String(pin));
  }
});

test('POST must be JSON', async () => {
  const handler = loadHandler();
  const cookie = await loginCookie(handler);
  const res = await call(handler, { action: 'inquiry-status', method: 'POST', body: { id: ID, status: 'replied' }, cookie, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(res.code, 415);
});

test('status change validates input and logs a timeline event', async () => {
  const handler = loadHandler();
  const cookie = await loginCookie(handler);
  const calls = [];
  stubFetch(calls);

  assert.equal((await call(handler, { action: 'inquiry-status', method: 'POST', body: { id: ID, status: 'bogus' }, cookie })).code, 400);
  assert.equal((await call(handler, { action: 'inquiry-status', method: 'POST', body: { id: 'x;drop', status: 'replied' }, cookie })).code, 400);
  assert.equal(calls.length, 0);

  const ok = await call(handler, { action: 'inquiry-status', method: 'POST', body: { id: ID, status: 'call_booked' }, cookie });
  assert.equal(ok.code, 200, JSON.stringify(ok.body));
  assert.equal(calls[0].method, 'PATCH');
  assert.equal(calls[0].body.status, 'call_booked');
  const ev = calls.find((c) => c.url.endsWith('/inquiry_events'));
  assert.equal(ev.body.title, 'Status changed to Call booked');
});

test('a session needs a valid date and a sane duration', async () => {
  const handler = loadHandler();
  const cookie = await loginCookie(handler);
  stubFetch([]);
  const noDate = await call(handler, { action: 'session-create', method: 'POST', body: { client_id: ID }, cookie });
  assert.equal(noDate.code, 400);
  const badLen = await call(handler, { action: 'session-create', method: 'POST', body: { client_id: ID, scheduled_at: '2027-01-05T10:00:00Z', duration_minutes: 9999 }, cookie });
  assert.equal(badLen.code, 400);
});
