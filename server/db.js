// ─────────────────────────────────────────────────────────────────────────────
// Capa de base de datos — SQLite incorporado en Node 24 (node:sqlite).
// Un único archivo en data/brandforge.db. Sin dependencias nativas.
//
// Modelo multi-usuario desde el día 1: mientras no haya login con Google, todo
// cuelga de un usuario local por defecto (id = 1). Cuando se añada OAuth, basta
// con crear filas en `users` y filtrar por user_id (ya se hace en todas partes).
// ─────────────────────────────────────────────────────────────────────────────
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// En Vercel (serverless) el disco del proyecto es de solo lectura; solo /tmp es
// escribible (y efímero). Local/VPS usan la carpeta data/ del proyecto.
export const DATA_DIR = process.env.VERCEL ? '/tmp/creatifai-data' : join(__dirname, '..', 'data');
export const MEDIA_DIR = join(DATA_DIR, 'media');
const DB_PATH = join(DATA_DIR, 'brandforge.db');

// Asegurar que existen las carpetas antes de abrir la BD.
mkdirSync(MEDIA_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);

// PRAGMAs recomendados: WAL para concurrencia lectura/escritura y claves foráneas.
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

// ── Esquema ──────────────────────────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    google_id  TEXT UNIQUE,
    email      TEXT,
    name       TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS brands (
    id             TEXT PRIMARY KEY,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name           TEXT NOT NULL DEFAULT '',
    type           TEXT NOT NULL DEFAULT 'new',
    logo           TEXT NOT NULL DEFAULT '',
    tone           TEXT NOT NULL DEFAULT '',
    style_keywords TEXT NOT NULL DEFAULT '',
    palette        TEXT NOT NULL DEFAULT '[]',   -- JSON
    strategies     TEXT NOT NULL DEFAULT '[]',   -- JSON
    plan           TEXT NOT NULL DEFAULT '[]',   -- JSON
    history        TEXT NOT NULL DEFAULT '[]',   -- JSON
    brand_images   TEXT NOT NULL DEFAULT '[]',   -- JSON: [{role, image(dataURL)}] para generar creatividades
    ref_images     TEXT NOT NULL DEFAULT '[]',   -- JSON: [dataURL] referencias de diseño
    updated_at     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_brands_user ON brands(user_id);

  CREATE TABLE IF NOT EXISTS library_items (
    id           TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type         TEXT NOT NULL DEFAULT '',
    brand        TEXT NOT NULL DEFAULT '',
    format_label TEXT NOT NULL DEFAULT '',
    prompt       TEXT NOT NULL DEFAULT '',
    image_path   TEXT,                            -- ruta relativa en data/media, o NULL
    data         TEXT NOT NULL DEFAULT '{}',      -- JSON: campos extra (network, caption, hashtags…)
    created_at   TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_library_user ON library_items(user_id);

  CREATE TABLE IF NOT EXISTS settings (
    user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    text_provider  TEXT NOT NULL DEFAULT 'gemini',
    text_model     TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
    image_provider TEXT NOT NULL DEFAULT 'none',
    image_model    TEXT NOT NULL DEFAULT 'gemini-2.5-flash-image'
  );

  CREATE TABLE IF NOT EXISTS posts (
    id           TEXT PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    brand_id     TEXT,
    brand_name   TEXT NOT NULL DEFAULT '',
    text         TEXT NOT NULL DEFAULT '',
    image        TEXT,                            -- URL /media/... (referencia, no bytes)
    library_id   TEXT,                            -- item de biblioteca de origen
    targets      TEXT NOT NULL DEFAULT '[]',      -- JSON: redes elegidas
    status       TEXT NOT NULL DEFAULT 'draft',   -- draft | scheduled | published
    scheduled_at TEXT,
    results      TEXT NOT NULL DEFAULT '{}',      -- JSON: resultado por red tras publicar
    created_at   TEXT NOT NULL,
    published_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_posts_user ON posts(user_id);

  CREATE TABLE IF NOT EXISTS connections (
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    network      TEXT NOT NULL,                   -- instagram | facebook | linkedin | x | tiktok
    connected    INTEGER NOT NULL DEFAULT 0,
    account_name TEXT NOT NULL DEFAULT '',
    mode         TEXT NOT NULL DEFAULT 'simulado',-- simulado | real
    connected_at TEXT,
    PRIMARY KEY (user_id, network)
  );

  CREATE TABLE IF NOT EXISTS media (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    brand_id   TEXT,
    brand_name TEXT NOT NULL DEFAULT '',
    label      TEXT NOT NULL DEFAULT '',
    prompt     TEXT NOT NULL DEFAULT '',
    image_path TEXT,                              -- fichero en data/media (servido en /media)
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_media_user ON media(user_id);
`);

// ── Migraciones para BDs ya existentes (CREATE IF NOT EXISTS no añade columnas) ──
const brandCols = db.prepare('PRAGMA table_info(brands)').all().map(c => c.name);
if (!brandCols.includes('brand_images')) db.exec("ALTER TABLE brands ADD COLUMN brand_images TEXT NOT NULL DEFAULT '[]'");
if (!brandCols.includes('ref_images'))   db.exec("ALTER TABLE brands ADD COLUMN ref_images TEXT NOT NULL DEFAULT '[]'");

// ── Usuario local por defecto ────────────────────────────────────────────────
// id = 1 garantizado. getCurrentUser() lo devuelve hasta que exista login.
const now = new Date().toISOString();
db.prepare(
  `INSERT OR IGNORE INTO users (id, email, name, created_at) VALUES (1, ?, ?, ?)`
).run('local@brandforge', 'Usuario local', now);
db.prepare(
  `INSERT OR IGNORE INTO settings (user_id) VALUES (1)`
).run();

// ── Helpers ──────────────────────────────────────────────────────────────────
// Serializan/deserializan los campos JSON para que el resto del backend trabaje
// con objetos JS normales (la misma forma que ya usa el frontend Alpine).

function rowToBrand(r) {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    logo: r.logo,
    tone: r.tone,
    styleKeywords: r.style_keywords,
    palette: safeParse(r.palette, []),
    strategies: safeParse(r.strategies, []),
    plan: safeParse(r.plan, []),
    history: safeParse(r.history, []),
    brandImages: safeParse(r.brand_images, []),
    refImages: safeParse(r.ref_images, []),
    posts: [], // campo heredado que el frontend espera presente
  };
}

function rowToLibraryItem(r) {
  // Los campos extra (network, caption, hashtags…) viven en la columna `data`.
  return {
    ...safeParse(r.data, {}),
    id: r.id,
    type: r.type,
    brand: r.brand,
    formatLabel: r.format_label,
    prompt: r.prompt,
    image: r.image_path ? '/media/' + r.image_path : null,
  };
}

function safeParse(s, fallback) {
  try { return JSON.parse(s); } catch { return fallback; }
}

// ── Usuarios (login con Google) ──────────────────────────────────────────────
export function getUserById(id) {
  return db.prepare('SELECT id, email, name FROM users WHERE id = ?').get(id) || null;
}

// Busca el usuario por su google_id; si no existe, lo crea (y le siembra ajustes).
export function getOrCreateGoogleUser(profile) {
  const googleId = String(profile.id);
  const email = (profile.emails && profile.emails[0] && profile.emails[0].value) || '';
  const name  = profile.displayName || email || 'Usuario';
  let row = db.prepare('SELECT * FROM users WHERE google_id = ?').get(googleId);
  if (!row) {
    const info = db.prepare(
      'INSERT INTO users (google_id, email, name, created_at) VALUES (?, ?, ?, ?)'
    ).run(googleId, email, name, new Date().toISOString());
    const id = Number(info.lastInsertRowid);
    db.prepare('INSERT OR IGNORE INTO settings (user_id) VALUES (?)').run(id);
    row = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  } else if (email || name) {
    // refrescar datos por si cambiaron en Google
    db.prepare('UPDATE users SET email = ?, name = ? WHERE id = ?').run(email, name, row.id);
  }
  return { id: row.id, email, name };
}

export function getBrands(userId) {
  return db.prepare('SELECT * FROM brands WHERE user_id = ? ORDER BY updated_at ASC')
    .all(userId).map(rowToBrand);
}

export function upsertBrand(userId, b) {
  db.prepare(`
    INSERT INTO brands
      (id, user_id, name, type, logo, tone, style_keywords, palette, strategies, plan, history, brand_images, ref_images, updated_at)
    VALUES
      (@id, @user_id, @name, @type, @logo, @tone, @style_keywords, @palette, @strategies, @plan, @history, @brand_images, @ref_images, @updated_at)
    ON CONFLICT(id) DO UPDATE SET
      name           = excluded.name,
      type           = excluded.type,
      logo           = excluded.logo,
      tone           = excluded.tone,
      style_keywords = excluded.style_keywords,
      palette        = excluded.palette,
      strategies     = excluded.strategies,
      plan           = excluded.plan,
      history        = excluded.history,
      brand_images   = excluded.brand_images,
      ref_images     = excluded.ref_images,
      updated_at     = excluded.updated_at
  `).run({
    id: b.id,
    user_id: userId,
    name: b.name || '',
    type: b.type || 'new',
    logo: b.logo || '',
    tone: b.tone || '',
    style_keywords: b.styleKeywords || '',
    palette: JSON.stringify(b.palette || []),
    strategies: JSON.stringify(b.strategies || []),
    plan: JSON.stringify(b.plan || []),
    history: JSON.stringify(b.history || []),
    brand_images: JSON.stringify(b.brandImages || []),
    ref_images: JSON.stringify(b.refImages || []),
    updated_at: new Date().toISOString(),
  });
}

export function deleteBrand(userId, id) {
  db.prepare('DELETE FROM brands WHERE user_id = ? AND id = ?').run(userId, id);
}

export function getLibrary(userId) {
  return db.prepare('SELECT * FROM library_items WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId).map(rowToLibraryItem);
}

export function insertLibraryItem(userId, item, imagePath) {
  // Separar campos conocidos (columnas) del resto (van a `data` como JSON).
  const { id, type, brand, formatLabel, prompt, image, ...extra } = item;
  db.prepare(`
    INSERT INTO library_items (id, user_id, type, brand, format_label, prompt, image_path, data, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, userId, type || '', brand || '',
    formatLabel || '', prompt || '', imagePath || null,
    JSON.stringify(extra), new Date().toISOString()
  );
  return rowToLibraryItem(
    db.prepare('SELECT * FROM library_items WHERE id = ?').get(id)
  );
}

export function getLibraryItem(userId, id) {
  return db.prepare('SELECT * FROM library_items WHERE user_id = ? AND id = ?').get(userId, id);
}

export function deleteLibraryItem(userId, id) {
  db.prepare('DELETE FROM library_items WHERE user_id = ? AND id = ?').run(userId, id);
}

export function getSettings(userId) {
  const r = db.prepare('SELECT * FROM settings WHERE user_id = ?').get(userId);
  if (!r) return { textProvider:'gemini', textModel:'gemini-2.5-flash', imageProvider:'none', imageModel:'gemini-2.5-flash-image' };
  return {
    textProvider: r.text_provider,
    textModel: r.text_model,
    imageProvider: r.image_provider,
    imageModel: r.image_model,
  };
}

export function saveSettings(userId, s) {
  db.prepare(`
    INSERT INTO settings (user_id, text_provider, text_model, image_provider, image_model)
    VALUES (@user_id, @text_provider, @text_model, @image_provider, @image_model)
    ON CONFLICT(user_id) DO UPDATE SET
      text_provider  = excluded.text_provider,
      text_model     = excluded.text_model,
      image_provider = excluded.image_provider,
      image_model    = excluded.image_model
  `).run({
    user_id: userId,
    text_provider: s.textProvider || 'gemini',
    text_model: s.textModel || 'gemini-2.5-flash',
    image_provider: s.imageProvider || 'none',
    image_model: s.imageModel || 'gemini-2.5-flash-image',
  });
  return getSettings(userId);
}

// ── Publicaciones ────────────────────────────────────────────────────────────
function rowToPost(r) {
  return {
    id: r.id, brandId: r.brand_id, brand: r.brand_name,
    text: r.text, image: r.image, libraryId: r.library_id,
    targets: safeParse(r.targets, []), status: r.status,
    scheduledAt: r.scheduled_at || '', results: safeParse(r.results, {}),
    createdAt: r.created_at, publishedAt: r.published_at || '',
  };
}

export function getPosts(userId) {
  return db.prepare('SELECT * FROM posts WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId).map(rowToPost);
}

export function getPost(userId, id) {
  const r = db.prepare('SELECT * FROM posts WHERE user_id = ? AND id = ?').get(userId, id);
  return r ? rowToPost(r) : null;
}

export function upsertPost(userId, p) {
  db.prepare(`
    INSERT INTO posts (id, user_id, brand_id, brand_name, text, image, library_id, targets, status, scheduled_at, results, created_at, published_at)
    VALUES (@id, @user_id, @brand_id, @brand_name, @text, @image, @library_id, @targets, @status, @scheduled_at, @results, @created_at, @published_at)
    ON CONFLICT(id) DO UPDATE SET
      brand_id=excluded.brand_id, brand_name=excluded.brand_name, text=excluded.text,
      image=excluded.image, library_id=excluded.library_id, targets=excluded.targets,
      status=excluded.status, scheduled_at=excluded.scheduled_at, results=excluded.results,
      published_at=excluded.published_at
  `).run({
    id: p.id, user_id: userId, brand_id: p.brandId || '', brand_name: p.brand || '',
    text: p.text || '', image: p.image || null, library_id: p.libraryId || null,
    targets: JSON.stringify(p.targets || []), status: p.status || 'draft',
    scheduled_at: p.scheduledAt || null, results: JSON.stringify(p.results || {}),
    created_at: p.createdAt || new Date().toISOString(), published_at: p.publishedAt || null,
  });
  return getPost(userId, p.id);
}

export function deletePost(userId, id) {
  db.prepare('DELETE FROM posts WHERE user_id = ? AND id = ?').run(userId, id);
}

// ── Conexiones a redes sociales ──────────────────────────────────────────────
export function getConnections(userId) {
  const rows = db.prepare('SELECT * FROM connections WHERE user_id = ?').all(userId);
  const out = {};
  for (const r of rows) out[r.network] = { connected: !!r.connected, account: r.account_name, mode: r.mode };
  return out;
}

export function setConnection(userId, network, data) {
  db.prepare(`
    INSERT INTO connections (user_id, network, connected, account_name, mode, connected_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, network) DO UPDATE SET
      connected=excluded.connected, account_name=excluded.account_name,
      mode=excluded.mode, connected_at=excluded.connected_at
  `).run(userId, network, data.connected ? 1 : 0, data.account || '', data.mode || 'simulado', new Date().toISOString());
  return getConnections(userId);
}

// ── Media (galería de creatividades guardadas para publicar) ─────────────────
function rowToMedia(r) {
  return {
    id: r.id, brandId: r.brand_id, brand: r.brand_name, label: r.label,
    prompt: r.prompt, image: r.image_path ? '/media/' + r.image_path : null,
    createdAt: r.created_at,
  };
}

export function getMedia(userId) {
  return db.prepare('SELECT * FROM media WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId).map(rowToMedia);
}

export function insertMedia(userId, item, imagePath) {
  db.prepare(`
    INSERT INTO media (id, user_id, brand_id, brand_name, label, prompt, image_path, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(item.id, userId, item.brandId || '', item.brand || '', item.label || '', item.prompt || '', imagePath || null, new Date().toISOString());
  return rowToMedia(db.prepare('SELECT * FROM media WHERE id = ?').get(item.id));
}

export function getMediaItem(userId, id) {
  return db.prepare('SELECT * FROM media WHERE user_id = ? AND id = ?').get(userId, id);
}

export function deleteMedia(userId, id) {
  db.prepare('DELETE FROM media WHERE user_id = ? AND id = ?').run(userId, id);
}
