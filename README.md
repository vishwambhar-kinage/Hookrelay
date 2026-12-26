# HookRelay
Webhook delivery platform: Node.js, Express, React, PostgreSQL, Redis, BullMQ, Socket.IO, Google OAuth 2.0, JWT.

## Features
- Google sign-in, JWT sessions, role-based access control (admin, developer, viewer)
- Background delivery with 5 attempts and exponential backoff
- Idempotency keys, failed-event replay
- API keys, rate limiting, HMAC-SHA256 signatures
- Live delivery status

## Run
Needs Node 20+ and Docker.
1. `docker compose up -d`
2. In Google Cloud Console, create an OAuth web client with redirect URI `http://localhost:5173/auth/callback`
3. `cd server && cp .env.example .env` (add Google keys and a JWT secret), then `npm install`
4. Run `npm run api` and `npm run worker` in two terminals
5. `cd client && npm install && npm run dev`, then open http://localhost:5173

## Try it
Sign in, add endpoint `http://localhost:4000`, start `SECRET=<secret> npm run receiver` in `server`, create an API key, then:

    curl -X POST http://localhost:3000/v1/events -H "x-api-key: <key>" -H "idempotency-key: order-1" -H "content-type: application/json" -d '{"type":"order.paid","data":{"amount":499}}'

Stop the receiver to see retries; after 5 failures, use Replay.

## Limits
Delivery is at least once, so receivers should ignore repeated event ids. The URL check does not stop DNS rebinding. Sessions last one hour with no refresh token.
