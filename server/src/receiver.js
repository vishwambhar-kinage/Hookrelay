// Test receiver: SECRET=<endpoint secret> npm run receiver
import http from 'node:http';
import crypto from 'node:crypto';
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const expected = crypto.createHmac('sha256', process.env.SECRET || '').update(`${req.headers['x-timestamp']}.${body}`).digest('hex');
    const given = String(req.headers['x-signature']);
    const valid = given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    console.log(valid ? 'Verified:' : 'Bad signature:', body);
    res.writeHead(valid ? 200 : 401).end();
  });
}).listen(4000, () => console.log('Receiver on :4000'));
