# CreatifAI Studio

Estudio de branding y gestión de contenido para redes sociales asistido por IA.
SPA (Alpine.js + Tailwind) servida por un pequeño backend **Node + SQLite**, con
proxy de IA (Gemini / OpenAI / Anthropic) cuyas claves viven solo en el servidor.

## Funcionalidades
- **Marcas / Brand Kit**: logo (subido o generado con IA), paleta extraída del logo, tono y estilo.
- **Estrategia**: posicionamiento, persona, pilares y calendario editorial.
- **Calendario**: planner + vista mensual, export CSV.
- **Creatividades**: prompts por formato/red + imagen IA usando imágenes de marca y referencias.
- **Copys & Tags**: caption + hashtags por red.
- **Media**: galería de creatividades para enlazar a publicaciones.
- **Publicaciones**: cola de posts (imagen + texto + redes) con publicación a redes (modo simulado).
- **Biblioteca / Historial**: guardado y registro navegable de acciones.
- **Login con Google** (OAuth) y datos aislados por usuario.

## Requisitos
- Node.js >= 24 (usa el módulo nativo `node:sqlite` y `--env-file`).

## Puesta en marcha
```bash
npm install
cp .env.example .env     # y rellena tus claves
npm start                # http://localhost:3000
```

## Configuración (`.env`)
- `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` — motores de IA (en el servidor).
- `SESSION_SECRET` — sesiones.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` — login con Google (opcional; si faltan, modo local sin login).
- Tokens de redes (futuro): `META_ACCESS_TOKEN`, `LINKEDIN_ACCESS_TOKEN`, `X_BEARER_TOKEN`, `TIKTOK_ACCESS_TOKEN`.

> El `.env` y la carpeta `data/` (base de datos e imágenes subidas) están en `.gitignore` y no se suben.

## Estructura
```
server/   index.js (Express+rutas) · db.js (SQLite) · ai.js (proxy IA) · social.js (publicación)
public/   index.html (la app) · brand/ (assets de marca)
data/     brandforge.db · media/   (generado en runtime, ignorado por git)
```

## Estado de la publicación en redes
La estructura (conectar cuenta, enlazar media, publicar) está completa en **modo
simulado**. La publicación real en cada red requiere credenciales de desarrollador
(Meta/LinkedIn/X/TikTok); el punto de integración está marcado en `server/social.js`.
