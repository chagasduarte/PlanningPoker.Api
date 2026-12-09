const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const config = require('./config');
const { upsertUser, findUser, publicUser } = require('./users');
const { logActivity, listActivity } = require('./activity');

const TOKEN_TTL = '7d';
const STATE_COOKIE = 'oauth_state';

const providers = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    async fetchProfile(accessToken) {
      const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new Error('Falha ao obter perfil do Google');
      const p = await res.json();
      return { providerId: p.sub, name: p.name || p.email, email: p.email, avatarUrl: p.picture };
    },
  },
  github: {
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
    async fetchProfile(accessToken) {
      const headers = { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'planning-poker' };
      const res = await fetch('https://api.github.com/user', { headers });
      if (!res.ok) throw new Error('Falha ao obter perfil do GitHub');
      const p = await res.json();
      let email = p.email;
      if (!email) {
        // E-mail pode ser privado; busca o principal verificado.
        const r = await fetch('https://api.github.com/user/emails', { headers });
        if (r.ok) {
          const emails = await r.json();
          email = emails.find((e) => e.primary && e.verified)?.email ?? null;
        }
      }
      return { providerId: String(p.id), name: p.name || p.login, email, avatarUrl: p.avatar_url };
    },
  },
};

const enabled = (name) => {
  const c = config.oauth[name];
  return Boolean(providers[name] && c?.clientId && c?.clientSecret);
};
const redirectUri = (name) => `${config.apiUrl}/auth/${name}/callback`;

const signToken = (user) => jwt.sign({ sub: String(user.id) }, config.jwtSecret, { expiresIn: TOKEN_TTL });
const verifyToken = (token) => jwt.verify(token, config.jwtSecret);

/** Middleware HTTP: exige `Authorization: Bearer <jwt>`. */
async function requireAuth(req, res, next) {
  try {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const user = await findUser(verifyToken(token).sub);
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
}

/** Valida um token e devolve o usuário (ou null). Usado pelo socket.io. */
async function userFromToken(token) {
  try {
    return await findUser(verifyToken(token).sub);
  } catch {
    return null;
  }
}

const router = express.Router();
router.use(cookieParser());

router.get('/providers', (req, res) => {
  res.json(Object.keys(providers).filter(enabled));
});

router.get('/:provider', (req, res) => {
  const name = req.params.provider;
  if (!enabled(name)) return res.status(404).send('Provedor indisponível');

  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.apiUrl.startsWith('https'),
    maxAge: 10 * 60 * 1000,
  });
  const params = new URLSearchParams({
    client_id: config.oauth[name].clientId,
    redirect_uri: redirectUri(name),
    response_type: 'code',
    scope: providers[name].scope,
    state,
  });
  res.redirect(`${providers[name].authorizeUrl}?${params}`);
});

router.get('/:provider/callback', async (req, res) => {
  const name = req.params.provider;
  const fail = (reason) => res.redirect(`${config.frontendUrl}/?authError=${encodeURIComponent(reason)}`);
  if (!enabled(name)) return fail('provider_disabled');

  const { code, state, error } = req.query;
  if (error) return fail('access_denied');
  const expected = req.cookies[STATE_COOKIE];
  res.clearCookie(STATE_COOKIE);
  if (!code || !state || !expected || state !== expected) return fail('invalid_state');

  try {
    const tokenRes = await fetch(providers[name].tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: config.oauth[name].clientId,
        client_secret: config.oauth[name].clientSecret,
        code: String(code),
        redirect_uri: redirectUri(name),
        grant_type: 'authorization_code',
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) throw new Error('Troca de código falhou');

    const profile = await providers[name].fetchProfile(tokenData.access_token);
    const user = await upsertUser({ provider: name, ...profile });
    await logActivity(user.id, 'login', { provider: name });

    // Token no fragmento (#) para não aparecer em logs de servidor.
    res.redirect(`${config.frontendUrl}/login/callback#token=${signToken(user)}`);
  } catch (err) {
    console.error('Erro no callback OAuth:', err.message);
    fail('oauth_failed');
  }
});

router.get('/me/profile', requireAuth, (req, res) => res.json(publicUser(req.user)));

router.get('/me/activity', requireAuth, async (req, res) => {
  res.json(await listActivity(req.user.id, Number(req.query.limit) || 50));
});

router.post('/logout', requireAuth, async (req, res) => {
  await logActivity(req.user.id, 'logout');
  res.status(204).end();
});

module.exports = { router, userFromToken, requireAuth };
