import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { db, redis, connect, enqueue, safeUrl } from './core.js';
import { auth, authenticate, requireRole, cookie } from './auth.js';

await db.query(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
const app = express();
app.use(express.json({ limit: '100kb' }));
app.use('/auth', auth);
const hash = (v) => crypto.createHash('sha256').update(v).digest('hex');
const all = ['admin', 'developer', 'viewer'];
const editors = ['admin', 'developer'];
const guard = (...roles) => [authenticate, requireRole(...roles)];

// Event ingestion: API key, rate limit, idempotency
app.post('/v1/events', async (req, res) => {
  const key = (await db.query('SELECT id, org_id FROM api_keys WHERE key_hash=$1', [hash(req.get('x-api-key') || '')])).rows[0];
  if (!key) return res.status(401).json({ error: 'Invalid API key' });
  const bucket = `rate:${key.id}:${Math.floor(Date.now() / 60000)}`;
  const [[, count]] = await redis.multi().incr(bucket).expire(bucket, 60).exec();
  if (count > 100) return res.status(429).json({ error: 'Rate limit exceeded' });
  const idem = req.get('idempotency-key');
  const { type, data } = req.body || {};
  if (!idem || typeof type !== 'string' || data === undefined)
    return res.status(400).json({ error: 'Idempotency-Key header, type and data are required' });

  // One statement, so an event is never saved without its deliveries
  const created = (await db.query(`WITH e AS (INSERT INTO events(org_id,idem_key,type,payload) VALUES($1,$2,$3,$4)
    ON CONFLICT DO NOTHING RETURNING id), d AS (INSERT INTO deliveries(event_id,endpoint_id)
    SELECT e.id, p.id FROM e, endpoints p WHERE p.org_id=$1 RETURNING id)
    SELECT e.id, ARRAY(SELECT id FROM d) AS deliveries FROM e`,
    [key.org_id, idem, type, JSON.stringify(data)])).rows[0];
  if (!created) return res.status(200).json({ duplicate: true });
  await Promise.all(created.deliveries.map(enqueue));
  res.status(202).json({ eventId: created.id });
});

app.get('/api/me', authenticate, async (req, res) => {
  res.json((await db.query('SELECT org_id, name, role FROM memberships JOIN orgs ON orgs.id=org_id WHERE user_id=$1', [req.user.id])).rows);
});

const org = '/api/orgs/:orgId';
app.get(`${org}/deliveries`, guard(...all), async (req, res) => {
  res.json((await db.query(`SELECT d.id, e.type, p.url, d.status, d.attempts, d.response_code FROM deliveries d
    JOIN events e ON e.id=d.event_id JOIN endpoints p ON p.id=d.endpoint_id
    WHERE e.org_id=$1 ORDER BY d.id DESC LIMIT 100`, [req.params.orgId])).rows);
});
app.post(`${org}/endpoints`, guard(...editors), async (req, res) => {
  if (!(await safeUrl(req.body.url))) return res.status(400).json({ error: 'URL not allowed' });
  const secret = crypto.randomBytes(24).toString('hex');
  await db.query('INSERT INTO endpoints(org_id,url,secret) VALUES($1,$2,$3)', [req.params.orgId, req.body.url, secret]);
  res.status(201).json({ secret });
});
app.post(`${org}/api-keys`, guard('admin'), async (req, res) => {
  const apiKey = 'hr_' + crypto.randomBytes(24).toString('hex');
  await db.query('INSERT INTO api_keys(org_id,key_hash) VALUES($1,$2)', [req.params.orgId, hash(apiKey)]);
  res.status(201).json({ apiKey });
});
app.post(`${org}/members`, guard('admin'), async (req, res) => {
  const { email, role } = req.body;
  const user = (await db.query('SELECT id FROM users WHERE email=$1', [email])).rows[0];
  if (!user || user.id === req.user.id || !all.includes(role))
    return res.status(400).json({ error: 'User must have signed in once; you cannot change your own role' });
  await db.query(`INSERT INTO memberships VALUES($1,$2,$3)
    ON CONFLICT (user_id,org_id) DO UPDATE SET role=$3`, [user.id, req.params.orgId, role]);
  res.sendStatus(204);
});
app.post(`${org}/deliveries/:id/replay`, guard(...editors), async (req, res) => {
  const { rows } = await db.query(`UPDATE deliveries d SET status='pending', attempts=0, updated_at=now() FROM events e
    WHERE d.event_id=e.id AND d.id=$1 AND e.org_id=$2 AND d.status='dead' RETURNING d.id`,
    [Number(req.params.id) || 0, req.params.orgId]);
  if (!rows[0]) return res.status(404).json({ error: 'No failed delivery found' });
  await enqueue(rows[0].id);
  res.sendStatus(202);
});

// Live updates: the worker publishes to Redis, the API forwards to the right workspace
const server = http.createServer(app);
const io = new Server(server);
io.use(async (socket, next) => {
  try {
    const user = jwt.verify(cookie(socket.handshake.headers.cookie, 'token'), process.env.JWT_SECRET);
    const { rows } = await db.query('SELECT org_id FROM memberships WHERE user_id=$1', [user.id]);
    socket.join(rows.map((r) => `org:${r.org_id}`));
    next();
  } catch { next(new Error('Unauthorized')); }
});
const sub = connect();
sub.subscribe('updates');
sub.on('message', (_, orgId) => io.to(`org:${orgId}`).emit('delivery'));
server.listen(3000, () => console.log('API on :3000'));
