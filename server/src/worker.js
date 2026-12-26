import crypto from 'node:crypto';
import { Worker } from 'bullmq';
import { db, redis, connect, enqueue, safeUrl } from './core.js';

new Worker('deliveries', async (job) => {
  const d = (await db.query(`SELECT d.status, e.id AS event_id, e.org_id, e.type, e.payload, p.url, p.secret
    FROM deliveries d JOIN events e ON e.id=d.event_id JOIN endpoints p ON p.id=d.endpoint_id WHERE d.id=$1`, [job.data.id])).rows[0];
  if (!d || d.status !== 'pending') return;

  const body = JSON.stringify({ id: d.event_id, type: d.type, data: d.payload });
  const time = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', d.secret).update(`${time}.${body}`).digest('hex');
  let code = null;
  try {
    if (await safeUrl(d.url)) code = (await fetch(d.url, {
      method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', 'x-timestamp': String(time), 'x-signature': signature },
    })).status;
  } catch { /* network error or timeout: retry */ }

  const ok = code >= 200 && code < 300;
  const attempt = job.attemptsMade + 1;
  const status = ok ? 'delivered' : attempt >= job.opts.attempts ? 'dead' : 'pending';
  await db.query('UPDATE deliveries SET status=$2, attempts=$3, response_code=$4, updated_at=now() WHERE id=$1',
    [job.data.id, status, attempt, code]);
  await redis.publish('updates', String(d.org_id));
  if (!ok) throw new Error(`Delivery failed: ${code}`);
}, { connection: connect(), concurrency: 10 });

// Recover deliveries saved in PostgreSQL but missing from the queue
setInterval(async () => {
  const { rows } = await db.query("SELECT id FROM deliveries WHERE status='pending' AND updated_at < now() - interval '1 minute'");
  await Promise.all(rows.map((r) => enqueue(r.id)));
}, 30000);
console.log('Worker running');
