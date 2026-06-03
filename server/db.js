// ─────────────────────────────────────────────────────────────────────────────
// Capa de datos — libSQL / Turso.
//
// • Local / VPS:  usa un archivo libSQL (file:…/creatifai.db) — persiste en disco.
// • Vercel/prod:  usa Turso (TURSO_DATABASE_URL + TURSO_AUTH_TOKEN) — persiste en
//   la nube, así los datos de cada usuario se guardan de verdad en serverless.
//
// Las imágenes (creatividades, media, logos) se guardan como data URL en la propia
// BD, así no hacen falta ficheros ni un object storage aparte.
//
// Multi-usuario: todo cuelga de user_id. Sin login, usuario local id = 1.
// ─────────────────────────────────────────────────────────────────────────────
import { createClient } from '@libsql/client';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// Carpeta de datos local (en Vercel /tmp es lo único escribible; solo se usa si NO
// hay Turso configurado).
export const DATA_DIR = process.env.VERCEL ? '/tmp/creatifai-data' : join(__dirname, '..', 'data');

const TURSO_URL = process.env.TURSO_DATABASE_URL;
let url, authToken;
if (TURSO_URL) {
  url = TURSO_URL;
  authToken = process.env.TURSO_AUTH_TOKEN;
} else {
  mkdirSync(DATA_DIR, { recursive: true });
  url = 'file:' + join(DATA_DIR, 'creatifai.db');
}
export const db = createClient({ url, authToken });
export const usingTurso = !!TURSO_URL;

// ── Esquema ──────────────────────────────────────────────────────────────────
await db.executeMultiple(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    google_id TEXT UNIQUE, email TEXT, name TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS brands (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
    name TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'new',
    logo TEXT NOT NULL DEFAULT '', tone TEXT NOT NULL DEFAULT '',
    style_keywords TEXT NOT NULL DEFAULT '',
    palette TEXT NOT NULL DEFAULT '[]', strategies TEXT NOT NULL DEFAULT '[]',
    plan TEXT NOT NULL DEFAULT '[]', history TEXT NOT NULL DEFAULT '[]',
    brand_images TEXT NOT NULL DEFAULT '[]', ref_images TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_brands_user ON brands(user_id);
  CREATE TABLE IF NOT EXISTS library_items (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
    type TEXT NOT NULL DEFAULT '', brand TEXT NOT NULL DEFAULT '',
    format_label TEXT NOT NULL DEFAULT '', prompt TEXT NOT NULL DEFAULT '',
    image TEXT, data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_library_user ON library_items(user_id);
  CREATE TABLE IF NOT EXISTS settings (
    user_id INTEGER PRIMARY KEY,
    text_provider TEXT NOT NULL DEFAULT 'gemini', text_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
    image_provider TEXT NOT NULL DEFAULT 'none', image_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash-image'
  );
  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
    brand_id TEXT, brand_name TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '',
    image TEXT, library_id TEXT, targets TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'draft', scheduled_at TEXT,
    results TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, published_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id);
  CREATE TABLE IF NOT EXISTS connections (
    user_id INTEGER NOT NULL, network TEXT NOT NULL,
    connected INTEGER NOT NULL DEFAULT 0, account_name TEXT NOT NULL DEFAULT '',
    mode TEXT NOT NULL DEFAULT 'simulado', connected_at TEXT,
    PRIMARY KEY (user_id, network)
  );
  CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
    brand_id TEXT, brand_name TEXT NOT NULL DEFAULT '', label TEXT NOT NULL DEFAULT '',
    prompt TEXT NOT NULL DEFAULT '', image TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id);
`);

// Usuario local por defecto (id = 1) + sus ajustes.
const now = new Date().toISOString();
await db.execute({ sql: `INSERT OR IGNORE INTO users (id, email, name, created_at) VALUES (1, ?, ?, ?)`, args: ['local@creatifai', 'Usuario local', now] });
await db.execute(`INSERT OR IGNORE INTO settings (user_id) VALUES (1)`);

// ── Helpers ──────────────────────────────────────────────────────────────────
function safeParse(s, fallback) { try { return JSON.parse(s); } catch { return fallback; } }
const rows = (r) => r.rows;
const one = (r) => r.rows[0] || null;

function rowToBrand(r) {
  return {
    id: r.id, name: r.name, type: r.type, logo: r.logo, tone: r.tone,
    styleKeywords: r.style_keywords, palette: safeParse(r.palette, []),
    strategies: safeParse(r.strategies, []), plan: safeParse(r.plan, []),
    history: safeParse(r.history, []), brandImages: safeParse(r.brand_images, []),
    refImages: safeParse(r.ref_images, []), posts: [],
  };
}
function rowToLibraryItem(r) {
  return { ...safeParse(r.data, {}), id: r.id, type: r.type, brand: r.brand,
    formatLabel: r.format_label, prompt: r.prompt, image: r.image || null };
}
function rowToPost(r) {
  return { id: r.id, brandId: r.brand_id, brand: r.brand_name, text: r.text,
    image: r.image, libraryId: r.library_id, targets: safeParse(r.targets, []),
    status: r.status, scheduledAt: r.scheduled_at || '', results: safeParse(r.results, {}),
    createdAt: r.created_at, publishedAt: r.published_at || '' };
}
function rowToMedia(r) {
  return { id: r.id, brandId: r.brand_id, brand: r.brand_name, label: r.label,
    prompt: r.prompt, image: r.image || null, createdAt: r.created_at };
}

// ── Usuarios ─────────────────────────────────────────────────────────────────
export async function getUserById(id) {
  return one(await db.execute({ sql: 'SELECT id, email, name FROM users WHERE id = ?', args: [id] }));
}
export async function getOrCreateGoogleUser(profile) {
  const googleId = String(profile.id);
  const email = (profile.emails && profile.emails[0] && profile.emails[0].value) || '';
  const name = profile.displayName || email || 'Usuario';
  let row = one(await db.execute({ sql: 'SELECT * FROM users WHERE google_id = ?', args: [googleId] }));
  if (!row) {
    const info = await db.execute({ sql: 'INSERT INTO users (google_id, email, name, created_at) VALUES (?, ?, ?, ?)', args: [googleId, email, name, new Date().toISOString()] });
    const id = Number(info.lastInsertRowid);
    await db.execute({ sql: 'INSERT OR IGNORE INTO settings (user_id) VALUES (?)', args: [id] });
    row = one(await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [id] }));
  } else if (email || name) {
    await db.execute({ sql: 'UPDATE users SET email = ?, name = ? WHERE id = ?', args: [email, name, row.id] });
  }
  return { id: row.id, email, name };
}

// ── Marcas ───────────────────────────────────────────────────────────────────
export async function getBrands(userId) {
  return rows(await db.execute({ sql: 'SELECT * FROM brands WHERE user_id = ? ORDER BY updated_at ASC', args: [userId] })).map(rowToBrand);
}
export async function upsertBrand(userId, b) {
  await db.execute({ sql: `
    INSERT INTO brands (id, user_id, name, type, logo, tone, style_keywords, palette, strategies, plan, history, brand_images, ref_images, updated_at)
    VALUES (:id, :user_id, :name, :type, :logo, :tone, :style_keywords, :palette, :strategies, :plan, :history, :brand_images, :ref_images, :updated_at)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, logo=excluded.logo,
      tone=excluded.tone, style_keywords=excluded.style_keywords, palette=excluded.palette,
      strategies=excluded.strategies, plan=excluded.plan, history=excluded.history,
      brand_images=excluded.brand_images, ref_images=excluded.ref_images, updated_at=excluded.updated_at`,
    args: {
      id: b.id, user_id: userId, name: b.name || '', type: b.type || 'new', logo: b.logo || '',
      tone: b.tone || '', style_keywords: b.styleKeywords || '', palette: JSON.stringify(b.palette || []),
      strategies: JSON.stringify(b.strategies || []), plan: JSON.stringify(b.plan || []),
      history: JSON.stringify(b.history || []), brand_images: JSON.stringify(b.brandImages || []),
      ref_images: JSON.stringify(b.refImages || []), updated_at: new Date().toISOString(),
    } });
}
export async function deleteBrand(userId, id) {
  await db.execute({ sql: 'DELETE FROM brands WHERE user_id = ? AND id = ?', args: [userId, id] });
}

// ── Biblioteca ───────────────────────────────────────────────────────────────
export async function getLibrary(userId) {
  return rows(await db.execute({ sql: 'SELECT * FROM library_items WHERE user_id = ? ORDER BY created_at DESC', args: [userId] })).map(rowToLibraryItem);
}
export async function insertLibraryItem(userId, item) {
  const { id, type, brand, formatLabel, prompt, image, ...extra } = item;
  await db.execute({ sql: `INSERT INTO library_items (id, user_id, type, brand, format_label, prompt, image, data, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [id, userId, type || '', brand || '', formatLabel || '', prompt || '', image || null, JSON.stringify(extra), new Date().toISOString()] });
  return rowToLibraryItem(one(await db.execute({ sql: 'SELECT * FROM library_items WHERE id = ?', args: [id] })));
}
export async function deleteLibraryItem(userId, id) {
  await db.execute({ sql: 'DELETE FROM library_items WHERE user_id = ? AND id = ?', args: [userId, id] });
}

// ── Ajustes ──────────────────────────────────────────────────────────────────
export async function getSettings(userId) {
  const r = one(await db.execute({ sql: 'SELECT * FROM settings WHERE user_id = ?', args: [userId] }));
  if (!r) return { textProvider: 'gemini', textModel: 'gemini-2.5-flash', imageProvider: 'none', imageModel: 'gemini-2.5-flash-image' };
  return { textProvider: r.text_provider, textModel: r.text_model, imageProvider: r.image_provider, imageModel: r.image_model };
}
export async function saveSettings(userId, s) {
  await db.execute({ sql: `INSERT INTO settings (user_id, text_provider, text_model, image_provider, image_model)
    VALUES (:user_id, :text_provider, :text_model, :image_provider, :image_model)
    ON CONFLICT(user_id) DO UPDATE SET text_provider=excluded.text_provider, text_model=excluded.text_model,
      image_provider=excluded.image_provider, image_model=excluded.image_model`,
    args: { user_id: userId, text_provider: s.textProvider || 'gemini', text_model: s.textModel || 'gemini-2.5-flash',
      image_provider: s.imageProvider || 'none', image_model: s.imageModel || 'gemini-2.5-flash-image' } });
  return getSettings(userId);
}

// ── Publicaciones ────────────────────────────────────────────────────────────
export async function getPosts(userId) {
  return rows(await db.execute({ sql: 'SELECT * FROM posts WHERE user_id = ? ORDER BY created_at DESC', args: [userId] })).map(rowToPost);
}
export async function getPost(userId, id) {
  const r = one(await db.execute({ sql: 'SELECT * FROM posts WHERE user_id = ? AND id = ?', args: [userId, id] }));
  return r ? rowToPost(r) : null;
}
export async function upsertPost(userId, p) {
  await db.execute({ sql: `INSERT INTO posts (id, user_id, brand_id, brand_name, text, image, library_id, targets, status, scheduled_at, results, created_at, published_at)
    VALUES (:id, :user_id, :brand_id, :brand_name, :text, :image, :library_id, :targets, :status, :scheduled_at, :results, :created_at, :published_at)
    ON CONFLICT(id) DO UPDATE SET brand_id=excluded.brand_id, brand_name=excluded.brand_name, text=excluded.text,
      image=excluded.image, library_id=excluded.library_id, targets=excluded.targets, status=excluded.status,
      scheduled_at=excluded.scheduled_at, results=excluded.results, published_at=excluded.published_at`,
    args: { id: p.id, user_id: userId, brand_id: p.brandId || '', brand_name: p.brand || '', text: p.text || '',
      image: p.image || null, library_id: p.libraryId || null, targets: JSON.stringify(p.targets || []),
      status: p.status || 'draft', scheduled_at: p.scheduledAt || null, results: JSON.stringify(p.results || {}),
      created_at: p.createdAt || new Date().toISOString(), published_at: p.publishedAt || null } });
  return getPost(userId, p.id);
}
export async function deletePost(userId, id) {
  await db.execute({ sql: 'DELETE FROM posts WHERE user_id = ? AND id = ?', args: [userId, id] });
}

// ── Conexiones ───────────────────────────────────────────────────────────────
export async function getConnections(userId) {
  const out = {};
  for (const r of rows(await db.execute({ sql: 'SELECT * FROM connections WHERE user_id = ?', args: [userId] })))
    out[r.network] = { connected: !!r.connected, account: r.account_name, mode: r.mode };
  return out;
}
export async function setConnection(userId, network, data) {
  await db.execute({ sql: `INSERT INTO connections (user_id, network, connected, account_name, mode, connected_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, network) DO UPDATE SET connected=excluded.connected, account_name=excluded.account_name,
      mode=excluded.mode, connected_at=excluded.connected_at`,
    args: [userId, network, data.connected ? 1 : 0, data.account || '', data.mode || 'simulado', new Date().toISOString()] });
  return getConnections(userId);
}

// ── Media ────────────────────────────────────────────────────────────────────
export async function getMedia(userId) {
  return rows(await db.execute({ sql: 'SELECT * FROM media WHERE user_id = ? ORDER BY created_at DESC', args: [userId] })).map(rowToMedia);
}
export async function insertMedia(userId, item) {
  await db.execute({ sql: `INSERT INTO media (id, user_id, brand_id, brand_name, label, prompt, image, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [item.id, userId, item.brandId || '', item.brand || '', item.label || '', item.prompt || '', item.image || null, new Date().toISOString()] });
  return rowToMedia(one(await db.execute({ sql: 'SELECT * FROM media WHERE id = ?', args: [item.id] })));
}
export async function deleteMedia(userId, id) {
  await db.execute({ sql: 'DELETE FROM media WHERE user_id = ? AND id = ?', args: [userId, id] });
}
