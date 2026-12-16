// Sensoria ops dashboard API: the server half of /ops.
//
// Mirrors the 8 Lakes ops dashboard: a PIN unlocks the device for 12 hours.
// Every read and write goes through here with the service role key, so the
// browser never holds a database key and row level security stays closed.
//
// One function routed by ?action= keeps the Hobby plan's function count low.
//
// Env:
//   OPS_PIN              required, 4 to 8 digits (6 recommended)
//   OPS_SESSION_SECRET   optional; signs the session cookie. Defaults to a key
//                        derived from the service role key.
// Changing OPS_PIN signs everyone out, because the PIN is part of the signing key.

const { createHmac, createHash, timingSafeEqual } = require('node:crypto');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const OPS_PIN = (process.env.OPS_PIN || '').trim();
const SESSION_SECRET = process.env.OPS_SESSION_SECRET || SERVICE_ROLE_KEY || '';

const COOKIE = 'sen_ops';
const SESSION_HOURS = 12;
// A wrong PIN is logged in ops_login_attempts. After this many failures in the
// window the dashboard refuses every PIN, right or wrong, until the window passes.
const MAX_FAILS = 10;
const LOCK_MINUTES = 15;

const INQUIRY_STATUSES = ['new', 'replied', 'call_booked', 'client', 'archived'];
const OPEN_STATUSES = ['new', 'replied', 'call_booked'];
const SESSION_STATUSES = ['scheduled', 'completed', 'cancelled', 'no_show'];
const EVENT_TYPES = ['note', 'email', 'call', 'session', 'task'];
const DIRECTIONS = ['inbound', 'outbound', 'internal'];
const STATUS_LABEL = {
  new: 'New', replied: 'Replied', call_booked: 'Call booked', client: 'Client', archived: 'Archived',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- Supabase over REST, same shape as api/intake.js ----------

async function sb(path, { method = 'GET', body, prefer, count = false } = {}) {
  const headers = {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json',
  };
  const prefs = [prefer, count ? 'count=exact' : null].filter(Boolean);
  if (prefs.length) headers.Prefer = prefs.join(',');

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new HttpError(502, 'The database is not answering. If it has paused, restore it in Supabase.');
  }
  if (!res.ok) {
    const message = (data && (data.message || data.error)) || `Supabase responded ${res.status}`;
    console.error('Supabase error', res.status, message);
    const err = new HttpError(502, 'The database refused that request.');
    err.detail = message;
    err.code = data && data.code;
    throw err;
  }
  if (count) {
    const range = res.headers.get('content-range') || '';
    const total = Number(range.split('/')[1]);
    return Number.isFinite(total) ? total : 0;
  }
  return data;
}

// ---------- session cookie ----------

function signingKey() {
  return createHash('sha256').update(`${SESSION_SECRET}|${OPS_PIN}|sensoria-ops`).digest();
}

function sign(value) {
  return createHmac('sha256', signingKey()).update(value).digest('base64url');
}

function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

function readCookie(req, name) {
  const header = req.headers && req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function isAuthed(req) {
  if (!OPS_PIN || !SESSION_SECRET) return false;
  const token = readCookie(req, COOKIE);
  if (!token) return false;
  const [expires, mac] = token.split('.');
  if (!expires || !mac || !/^\d+$/.test(expires)) return false;
  if (Number(expires) < Date.now()) return false;
  return safeEqual(mac, sign(expires));
}

function setSessionCookie(res) {
  const expires = String(Date.now() + SESSION_HOURS * 3600 * 1000);
  const token = `${expires}.${sign(expires)}`;
  res.setHeader('Set-Cookie',
    `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
}

function clientIp(req) {
  const fwd = (req.headers && req.headers['x-forwarded-for']) || '';
  return String(fwd).split(',')[0].trim().slice(0, 64) || null;
}

// ---------- helpers ----------

function str(value, max = 5000) {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, max);
}

function uuid(value, what = 'id') {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, `Missing or invalid ${what}.`);
  return value;
}

function oneOf(value, allowed, what) {
  if (!allowed.includes(value)) throw new HttpError(400, `Invalid ${what}.`);
  return value;
}

function isoOrNull(value, what) {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `Invalid ${what}.`);
  return d.toISOString();
}

function inList(values) {
  return `in.(${values.join(',')})`;
}

async function logEvent(inquiryId, { event_type, direction, title, body }) {
  await sb('inquiry_events', {
    method: 'POST',
    body: { inquiry_id: inquiryId, event_type, direction, title, body: body || null, created_by: 'ops' },
  });
}

// ---------- actions ----------

async function login(req, res, payload) {
  const pin = str(payload.pin, 16);
  const since = new Date(Date.now() - LOCK_MINUTES * 60 * 1000).toISOString();

  let fails;
  try {
    fails = await sb(`ops_login_attempts?ok=is.false&attempted_at=gte.${encodeURIComponent(since)}&select=id`, { count: true });
  } catch (error) {
    // Fail closed: without the attempts table there is no lockout, so no login.
    if (error.code === '42P01' || /ops_login_attempts/.test(error.detail || '')) {
      throw new HttpError(503, 'The dashboard is not set up yet: run migration 0005 in Supabase.');
    }
    throw error;
  }
  if (fails >= MAX_FAILS) {
    throw new HttpError(429, `Too many wrong PINs. The dashboard is locked for ${LOCK_MINUTES} minutes.`);
  }

  const ok = /^\d+$/.test(pin) && safeEqual(pin, OPS_PIN);
  await sb('ops_login_attempts', { method: 'POST', body: { ok, ip: clientIp(req) } });

  if (!ok) {
    const left = MAX_FAILS - fails - 1;
    throw new HttpError(401, left > 0 ? 'That PIN is not right.' : `Too many wrong PINs. The dashboard is locked for ${LOCK_MINUTES} minutes.`);
  }
  setSessionCookie(res);
  return { ok: true };
}

async function summary() {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86400 * 1000).toISOString();
  const nowIso = now.toISOString();

  const [newThisWeek, open, clientRows, upcoming, nextSessions] = await Promise.all([
    sb(`inquiries?submitted_at=gte.${encodeURIComponent(weekAgo)}&select=id`, { count: true }),
    sb(`inquiries?status=${inList(OPEN_STATUSES)}&select=id`, { count: true }),
    sb('inquiries?status=eq.client&select=client_id'),
    sb(`sessions?status=eq.scheduled&scheduled_at=gte.${encodeURIComponent(nowIso)}&select=id`, { count: true }),
    sb(`sessions?status=eq.scheduled&scheduled_at=gte.${encodeURIComponent(nowIso)}&order=scheduled_at.asc&limit=5&select=id,client_id,package,scheduled_at,duration_minutes,clients(full_name)`),
  ]);

  return {
    ok: true,
    stats: {
      new_this_week: newThisWeek,
      open,
      active_clients: new Set((clientRows || []).map((r) => r.client_id)).size,
      upcoming_sessions: upcoming,
    },
    next_sessions: nextSessions || [],
  };
}

async function inquiries(query) {
  const status = str(query.status, 20) || 'open';
  let filter;
  if (status === 'open') filter = `status=${inList(OPEN_STATUSES)}`;
  else if (status === 'all') filter = '';
  else filter = `status=eq.${oneOf(status, INQUIRY_STATUSES, 'status')}`;

  const rows = await sb(`inquiries?${filter ? `${filter}&` : ''}order=submitted_at.desc&limit=200&select=id,public_reference,client_id,name,email,message,status,source,submitted_at,clients(full_name,email)`);
  return { ok: true, inquiries: rows || [] };
}

async function setInquiryStatus(payload) {
  const id = uuid(payload.id);
  const status = oneOf(payload.status, INQUIRY_STATUSES, 'status');
  const rows = await sb(`inquiries?id=eq.${id}`, {
    method: 'PATCH',
    body: { status, updated_at: new Date().toISOString() },
    prefer: 'return=representation',
  });
  if (!rows || !rows.length) throw new HttpError(404, 'That enquiry no longer exists.');
  await logEvent(id, { event_type: 'status', direction: 'internal', title: `Status changed to ${STATUS_LABEL[status]}` });
  return { ok: true, inquiry: rows[0] };
}

async function clients(query) {
  const q = str(query.q, 80).replace(/[,()*%\\]/g, ' ').trim();
  const filter = q ? `or=(full_name.ilike.*${encodeURIComponent(q)}*,email.ilike.*${encodeURIComponent(q)}*)&` : '';
  const rows = await sb(`clients?${filter}order=updated_at.desc&limit=100&select=id,full_name,email,phone,created_at`);
  return { ok: true, clients: rows || [] };
}

async function clientDetail(query) {
  const id = uuid(query.id, 'client id');
  const [clientRows, inquiryRows, sessionRows] = await Promise.all([
    sb(`clients?id=eq.${id}&select=*`),
    sb(`inquiries?client_id=eq.${id}&order=submitted_at.desc&select=*`),
    sb(`sessions?client_id=eq.${id}&order=scheduled_at.desc.nullslast&select=*`),
  ]);
  if (!clientRows || !clientRows.length) throw new HttpError(404, 'That client no longer exists.');

  const ids = (inquiryRows || []).map((r) => r.id);
  const events = ids.length
    ? await sb(`inquiry_events?inquiry_id=${inList(ids)}&order=occurred_at.desc&limit=300&select=*`)
    : [];

  return {
    ok: true,
    client: clientRows[0],
    inquiries: inquiryRows || [],
    sessions: sessionRows || [],
    events: events || [],
  };
}

async function updateClient(payload) {
  const id = uuid(payload.id, 'client id');
  const body = { updated_at: new Date().toISOString() };
  if ('full_name' in payload) {
    body.full_name = str(payload.full_name, 200);
    if (!body.full_name) throw new HttpError(400, 'A client needs a name.');
  }
  if ('phone' in payload) body.phone = str(payload.phone, 60) || null;
  if ('notes' in payload) body.notes = str(payload.notes, 20000) || null;
  const rows = await sb(`clients?id=eq.${id}`, { method: 'PATCH', body, prefer: 'return=representation' });
  if (!rows || !rows.length) throw new HttpError(404, 'That client no longer exists.');
  return { ok: true, client: rows[0] };
}

async function addEvent(payload) {
  const inquiryId = uuid(payload.inquiry_id, 'enquiry');
  const event_type = oneOf(payload.event_type, EVENT_TYPES, 'entry type');
  const direction = oneOf(payload.direction || 'internal', DIRECTIONS, 'direction');
  const title = str(payload.title, 200);
  if (!title) throw new HttpError(400, 'Give the entry a short title.');
  const body = str(payload.body, 20000);
  const rows = await sb('inquiry_events', {
    method: 'POST',
    body: { inquiry_id: inquiryId, event_type, direction, title, body: body || null, created_by: 'ops' },
    prefer: 'return=representation',
  });
  return { ok: true, event: rows && rows[0] };
}

async function sessions(query) {
  const range = str(query.range, 20) || 'upcoming';
  const nowIso = encodeURIComponent(new Date().toISOString());
  let filter;
  if (range === 'upcoming') filter = `status=eq.scheduled&scheduled_at=gte.${nowIso}&order=scheduled_at.asc`;
  else if (range === 'past') filter = `scheduled_at=lt.${nowIso}&order=scheduled_at.desc`;
  else if (range === 'all') filter = 'order=scheduled_at.desc.nullslast';
  else throw new HttpError(400, 'Invalid range.');
  const rows = await sb(`sessions?${filter}&limit=200&select=id,client_id,package,scheduled_at,duration_minutes,status,clients(full_name)`);
  return { ok: true, sessions: rows || [] };
}

function sessionFields(payload) {
  const body = {};
  if ('package' in payload) body.package = str(payload.package, 120) || null;
  if ('scheduled_at' in payload) body.scheduled_at = isoOrNull(payload.scheduled_at, 'date and time');
  if ('duration_minutes' in payload) {
    const n = Number(payload.duration_minutes);
    if (!Number.isInteger(n) || n < 5 || n > 600) throw new HttpError(400, 'Duration should be between 5 and 600 minutes.');
    body.duration_minutes = n;
  }
  if ('status' in payload) body.status = oneOf(payload.status, SESSION_STATUSES, 'session status');
  if ('private_notes' in payload) body.private_notes = str(payload.private_notes, 50000) || null;
  return body;
}

async function createSession(payload) {
  const body = { client_id: uuid(payload.client_id, 'client'), ...sessionFields(payload) };
  if (!body.scheduled_at) throw new HttpError(400, 'Pick a date and time for the session.');
  const rows = await sb('sessions', { method: 'POST', body, prefer: 'return=representation' });
  return { ok: true, session: rows && rows[0] };
}

async function updateSession(payload) {
  const id = uuid(payload.id, 'session');
  const body = { ...sessionFields(payload), updated_at: new Date().toISOString() };
  const rows = await sb(`sessions?id=eq.${id}`, { method: 'PATCH', body, prefer: 'return=representation' });
  if (!rows || !rows.length) throw new HttpError(404, 'That session no longer exists.');
  return { ok: true, session: rows[0] };
}

// ---------- router ----------

const GET_ACTIONS = { summary, inquiries, clients, client: clientDetail, sessions };
const POST_ACTIONS = {
  'inquiry-status': setInquiryStatus,
  'client-update': updateClient,
  event: addEvent,
  'session-create': createSession,
  'session-update': updateSession,
};

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const query = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const action = str(query.action, 40);

  try {
    if (!SUPABASE_URL || !SERVICE_ROLE_KEY) throw new HttpError(503, 'Supabase is not configured.');

    if (action === 'status') {
      return res.status(200).json({ ok: true, authed: isAuthed(req), pin_length: OPS_PIN.length || null });
    }

    if (req.method === 'POST') {
      // Only JSON. A cross-site HTML form cannot send it, which with the
      // SameSite=Strict cookie closes off forged requests.
      const type = String((req.headers && req.headers['content-type']) || '');
      if (!type.includes('application/json')) throw new HttpError(415, 'Send JSON.');
    }

    let payload = req.body;
    if (typeof payload === 'string' && payload.trim() === '') payload = null;
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { throw new HttpError(400, 'Invalid request.'); }
    }
    payload = payload || {};

    if (action === 'login') {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      if (!/^\d{4,8}$/.test(OPS_PIN)) throw new HttpError(503, 'The dashboard is not set up yet: OPS_PIN must be 4 to 8 digits.');
      return res.status(200).json(await login(req, res, payload));
    }
    if (action === 'logout') {
      clearSessionCookie(res);
      return res.status(200).json({ ok: true });
    }

    if (!isAuthed(req)) throw new HttpError(401, 'Please enter the PIN.');

    if (req.method === 'GET' && GET_ACTIONS[action]) {
      return res.status(200).json(await GET_ACTIONS[action](query));
    }
    if (req.method === 'POST' && POST_ACTIONS[action]) {
      return res.status(200).json(await POST_ACTIONS[action](payload));
    }
    throw new HttpError(404, 'Unknown action.');
  } catch (error) {
    if (error instanceof HttpError) {
      return res.status(error.status).json({ ok: false, error: error.message });
    }
    console.error('ops handler threw', error);
    return res.status(500).json({ ok: false, error: 'Something went wrong.' });
  }
};
