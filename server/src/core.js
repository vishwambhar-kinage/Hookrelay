import pg from 'pg';
import IORedis from 'ioredis';
import { Queue } from 'bullmq';
import dns from 'node:dns/promises';
import net from 'node:net';

export const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
export const connect = () => new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null });
export const redis = connect();
export const queue = new Queue('deliveries', { connection: redis });

// The job id stops the same delivery being queued twice
export const enqueue = (id) => queue.add('deliver', { id }, {
  jobId: `d-${id}`, attempts: 5, backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: true, removeOnFail: true,
});

// Basic SSRF protection: refuse private and local addresses
const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]])
  blocked.addSubnet(ip, bits);
export async function safeUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    if (process.env.ALLOW_PRIVATE_URLS === 'true') return true;
    const { address, family } = await dns.lookup(url.hostname);
    return family === 4 && !blocked.check(address);
  } catch { return false; }
}
