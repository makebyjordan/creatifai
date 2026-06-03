// ─────────────────────────────────────────────────────────────────────────────
// BrandForge AI Studio — servidor local.
//   • Sirve la app (public/index.html)
//   • API de datos respaldada por SQLite (server/db.js)
//   • Proxy de IA con las claves en el servidor (server/ai.js)
//
// Arranque:  npm install  &&  npm start   →   http://localhost:3000
// ─────────────────────────────────────────────────────────────────────────────
import express from 'express';
import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import jwt from 'jsonwebtoken';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DATA_DIR, usingTurso,
  getBrands, upsertBrand, deleteBrand,
  getLibrary, insertLibraryItem, deleteLibraryItem,
  getSettings, saveSettings,
  getUserById, getOrCreateGoogleUser,
  getPosts, getPost, upsertPost, deletePost,
  getConnections, setConnection,
  getMedia, insertMedia, deleteMedia,
} from './db.js';
import { isValidNetwork, networkLabel, publishPost, hasRealCreds } from './social.js';
import { callText, genImage, genLogos, keyStatus } from './ai.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');
const PORT = process.env.PORT || 3000;

// El login con Google se activa SOLO si hay credenciales en el .env. Sin ellas,
// la app sigue funcionando en modo local (usuario único id=1), sin pantalla de login.
const AUTH_ENABLED = !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
const LOCAL_USER_ID = 1;

const JWT_SECRET = process.env.SESSION_SECRET || 'dev-secret-cambiar';
const COOKIE = 'cai_session';

const app = express();
app.set('trust proxy', 1); // detrás del proxy HTTPS de Vercel/Nginx
// Imágenes de biblioteca pueden ser grandes (data URLs ~1MB): subimos el límite.
app.use(express.json({ limit: '25mb' }));

// Pequeño wrapper para no repetir try/catch en cada ruta async.
const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error(req.method, req.path, '→', e.message);
  res.status(500).json({ error: e.message || 'Error interno' });
});

// ── Autenticación (Google OAuth → cookie JWT) ────────────────────────────────
// Stateless: la identidad va firmada en una cookie httpOnly, así funciona también
// en serverless (Vercel), donde no hay memoria compartida entre peticiones.
function readUser(req) {
  const raw = req.headers.cookie || '';
  const m = raw.match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  if (!m) return null;
  try { return jwt.verify(decodeURIComponent(m[1]), JWT_SECRET); } catch { return null; }
}
function setSessionCookie(res, user) {
  const token = jwt.sign({ id: user.id, email: user.email, name: user.name }, JWT_SECRET, { expiresIn: '30d' });
  const secure = process.env.VERCEL || process.env.NODE_ENV === 'production';
  res.setHeader('Set-Cookie',
    `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? '; Secure' : ''}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
}

if (AUTH_ENABLED) {
  app.use(passport.initialize());
  passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: '/auth/google/callback',
  }, async (accessToken, refreshToken, profile, done) => {
    try { done(null, await getOrCreateGoogleUser(profile)); }
    catch (e) { done(e); }
  }));

  app.get('/auth/google', passport.authenticate('google', { scope: ['profile', 'email'], session: false }));
  app.get('/auth/google/callback',
    passport.authenticate('google', { session: false, failureRedirect: '/?login=failed' }),
    (req, res) => { setSessionCookie(res, req.user); res.redirect('/'); });
  app.post('/auth/logout', (req, res) => { clearSessionCookie(res); res.json({ ok: true }); });
}

// ── Identidad del usuario ────────────────────────────────────────────────────
function getCurrentUser(req) {
  if (!AUTH_ENABLED) return LOCAL_USER_ID;
  const u = readUser(req);
  return u ? u.id : null;
}

// Quién soy (lo usa el frontend para decidir si mostrar la pantalla de login).
app.get('/api/me', wrap(async (req, res) => {
  if (!AUTH_ENABLED) return res.json({ authEnabled: false, user: await getUserById(LOCAL_USER_ID) });
  const u = readUser(req);
  res.json({ authEnabled: true, user: u ? { name: u.name, email: u.email } : null });
}));

// Protege el resto de /api/* cuando el login está activo.
app.use('/api', (req, res, next) => {
  if (!AUTH_ENABLED || readUser(req)) return next();
  res.status(401).json({ error: 'No autenticado' });
});

// ── Estado completo (carga inicial del frontend) ─────────────────────────────
app.get('/api/state', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const [brands, library, settings, posts, connections, media] = await Promise.all([
    getBrands(userId), getLibrary(userId), getSettings(userId),
    getPosts(userId), getConnections(userId), getMedia(userId),
  ]);
  res.json({ brands, library, settings, posts, connections, media });
}));

// ── Marcas ───────────────────────────────────────────────────────────────────
app.put('/api/brands/:id', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const brand = req.body || {};
  brand.id = req.params.id; // la URL manda
  await upsertBrand(userId, brand);
  res.json({ ok: true });
}));

app.delete('/api/brands/:id', wrap(async (req, res) => {
  await deleteBrand(getCurrentUser(req), req.params.id);
  res.json({ ok: true });
}));

// ── Biblioteca ───────────────────────────────────────────────────────────────
// La imagen llega como data URL y se guarda tal cual en la BD (persiste siempre).
app.post('/api/library', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const item = req.body || {};
  if (!item.id) item.id = 'l' + Date.now();
  res.json(await insertLibraryItem(userId, item));
}));

app.delete('/api/library/:id', wrap(async (req, res) => {
  await deleteLibraryItem(getCurrentUser(req), req.params.id);
  res.json({ ok: true });
}));

// ── Media (galería de creatividades) ─────────────────────────────────────────
app.post('/api/media', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const item = req.body || {};
  if (!item.id) item.id = 'm' + Date.now();
  res.json(await insertMedia(userId, item));
}));

app.delete('/api/media/:id', wrap(async (req, res) => {
  await deleteMedia(getCurrentUser(req), req.params.id);
  res.json({ ok: true });
}));

// ── Ajustes (solo proveedor/modelo; las claves viven en el .env) ─────────────
app.put('/api/settings', wrap(async (req, res) => {
  res.json(await saveSettings(getCurrentUser(req), req.body || {}));
}));

// ── Proxy de IA ──────────────────────────────────────────────────────────────
app.get('/api/ai/health', wrap(async (req, res) => {
  res.json(keyStatus());
}));

app.post('/api/ai/text', wrap(async (req, res) => {
  res.json({ result: await callText(req.body || {}) });
}));

app.post('/api/ai/image', wrap(async (req, res) => {
  res.json({ image: await genImage(req.body || {}) });
}));

app.post('/api/ai/logos', wrap(async (req, res) => {
  res.json({ logos: await genLogos(req.body || {}) });
}));

// ── Publicaciones ────────────────────────────────────────────────────────────
app.post('/api/posts', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const p = req.body || {};
  if (!p.id) p.id = 'post' + Date.now();
  res.json(await upsertPost(userId, p));
}));

app.put('/api/posts/:id', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const p = req.body || {}; p.id = req.params.id;
  res.json(await upsertPost(userId, p));
}));

app.delete('/api/posts/:id', wrap(async (req, res) => {
  await deletePost(getCurrentUser(req), req.params.id);
  res.json({ ok: true });
}));

app.post('/api/posts/:id/publish', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const post = await getPost(userId, req.params.id);
  if (!post) return res.status(404).json({ error: 'Publicación no encontrada' });
  if (!post.targets.length) return res.status(400).json({ error: 'Elige al menos una red de destino' });
  const connections = await getConnections(userId);
  const { results, anyOk } = await publishPost(post, connections);
  post.results = results;
  post.status = anyOk ? 'published' : post.status;
  post.publishedAt = anyOk ? new Date().toISOString() : post.publishedAt;
  res.json(await upsertPost(userId, post));
}));

// ── Conexiones a redes sociales ──────────────────────────────────────────────
app.get('/api/connections', wrap(async (req, res) => {
  res.json(await getConnections(getCurrentUser(req)));
}));

// Conectar/desconectar. Hoy en modo "simulado" (sin OAuth real). Cuando se monte
// el OAuth de cada red, este endpoint redirigirá al flujo correspondiente.
app.post('/api/connections/:network', wrap(async (req, res) => {
  const userId = getCurrentUser(req);
  const network = req.params.network;
  if (!isValidNetwork(network)) return res.status(400).json({ error: 'Red no soportada' });
  const { connected, account } = req.body || {};
  const result = await setConnection(userId, network, {
    connected: !!connected,
    account: account || (connected ? '@demo-' + network : ''),
    mode: hasRealCreds(network) ? 'real' : 'simulado',
  });
  res.json(result);
}));

// ── Estáticos ────────────────────────────────────────────────────────────────
app.use(express.static(PUBLIC_DIR));

// En local/VPS arrancamos el servidor. En Vercel (serverless) NO se hace listen:
// la app se exporta y la invoca la función de api/index.js.
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    const ks = keyStatus();
    console.log(`\n  CreatifAI Studio  →  http://localhost:${PORT}`);
    console.log(`  Datos:  ${usingTurso ? 'Turso (nube) ✓' : join(DATA_DIR, 'creatifai.db')}`);
    console.log(`  Login Google:  ${AUTH_ENABLED ? 'ACTIVO ✓ (cookie JWT)' : 'desactivado (modo local sin login)'}`);
    console.log(`  Claves IA:  Gemini ${ks.gemini ? '✓' : '✗'}  ·  OpenAI ${ks.openai ? '✓' : '✗'}  ·  Anthropic ${ks.anthropic ? '✓' : '✗'}`);
    if (!ks.gemini && !ks.openai && !ks.anthropic)
      console.log('  ⚠  No hay ninguna clave de IA en .env — estrategia/copys/imágenes no funcionarán hasta añadir una.\n');
    else console.log('');
  });
}

export default app;
