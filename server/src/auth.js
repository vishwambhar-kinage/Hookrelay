import express from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { db } from './core.js';

export const auth = express.Router();
const redirect = () => `${process.env.CLIENT_URL}/auth/callback`;
export const cookie = (header = '', name) => header.split('; ').find((c) => c.startsWith(name + '='))?.slice(name.length + 1);
const options = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' };

auth.get('/google', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('state', state, { ...options, maxAge: 600000 });
  res.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirect(),
    response_type: 'code', scope: 'openid email', state,
  }));
});

auth.get('/callback', async (req, res) => {
  const { code, state } = req.query;
  if (!state || state !== cookie(req.headers.cookie, 'state')) return res.status(400).send('Invalid state');
  const token = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
    code, client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
    redirect_uri: redirect(), grant_type: 'authorization_code',
  }) })).json();
  const profile = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo',
    { headers: { authorization: `Bearer ${token.access_token}` } })).json();
  if (!profile.sub || !profile.email_verified) return res.status(401).send('Login failed');

  let user = (await db.query('SELECT id FROM users WHERE google_id=$1', [profile.sub])).rows[0];
  if (!user) {
    // New user, workspace and admin role are created together
    user = (await db.query(`WITH u AS (INSERT INTO users(google_id,email) VALUES($1,$2) RETURNING id),
      o AS (INSERT INTO orgs(name) VALUES($2) RETURNING id),
      m AS (INSERT INTO memberships SELECT u.id, o.id, 'admin' FROM u, o) SELECT id FROM u`,
      [profile.sub, profile.email])).rows[0];
  }
  res.cookie('token', jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '1h' }), options);
  res.redirect('/');
});

export function authenticate(req, res, next) {
  try {
    req.user = jwt.verify(cookie(req.headers.cookie, 'token'), process.env.JWT_SECRET);
    next();
  } catch { res.status(401).json({ error: 'Please sign in' }); }
}

export const requireRole = (...roles) => async (req, res, next) => {
  const { rows } = await db.query('SELECT role FROM memberships WHERE user_id=$1 AND org_id=$2',
    [req.user.id, Number(req.params.orgId) || 0]);
  if (!roles.includes(rows[0]?.role)) return res.status(403).json({ error: 'Forbidden' });
  next();
};
