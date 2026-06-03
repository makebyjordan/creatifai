// ─────────────────────────────────────────────────────────────────────────────
// Publicación en redes sociales.
//
// MODO ACTUAL: simulado. La estructura (conectar cuenta, elegir redes, publicar)
// está completa, pero la llamada real a cada API está pendiente de credenciales
// de desarrollador. En cuanto existan (variables de entorno + tokens OAuth),
// se sustituye el bloque "simulado" de cada red por la llamada real marcada con
// TODO REAL.
//
// Resumen de lo que requiere cada red para publicar de verdad:
//  • instagram/facebook → app de Meta Business + Graph API + permiso
//      instagram_content_publish / pages_manage_posts + revisión de Meta.
//  • linkedin           → app de LinkedIn + w_member_social / w_organization_social.
//  • x (twitter)        → app de X v2 (POST /2/tweets, media upload v1.1).
//  • tiktok             → TikTok Content Posting API (app aprobada).
// ─────────────────────────────────────────────────────────────────────────────

export const NETWORKS = {
  instagram: { label: 'Instagram', env: 'META_ACCESS_TOKEN' },
  facebook:  { label: 'Facebook',  env: 'META_ACCESS_TOKEN' },
  linkedin:  { label: 'LinkedIn',  env: 'LINKEDIN_ACCESS_TOKEN' },
  x:         { label: 'X (Twitter)', env: 'X_BEARER_TOKEN' },
  tiktok:    { label: 'TikTok',    env: 'TIKTOK_ACCESS_TOKEN' },
};

export function networkLabel(n) { return (NETWORKS[n] || {}).label || n; }
export function isValidNetwork(n) { return Object.prototype.hasOwnProperty.call(NETWORKS, n); }

// ¿Hay credenciales reales en el entorno para esta red?
export function hasRealCreds(network) {
  const env = (NETWORKS[network] || {}).env;
  return !!(env && process.env[env]);
}

// Publica un post en una red. `connection` = { connected, account, mode }.
// Devuelve { ok, simulated?, at, error? }.
export async function publishToNetwork(network, post, connection) {
  if (!isValidNetwork(network)) return { ok: false, error: 'Red no soportada' };
  if (!connection || !connection.connected) return { ok: false, error: 'Cuenta no conectada' };

  // TODO REAL: si hasRealCreds(network), llamar aquí a la API correspondiente
  // usando el token de la conexión / del entorno y devolver { ok, id, at }.
  // Ejemplo (Meta IG): crear media container → publicar; (LinkedIn) /ugcPosts; etc.
  if (hasRealCreds(network)) {
    // De momento, aun con credenciales, no ejecutamos llamadas reales sin tu visto bueno.
    return { ok: true, at: new Date().toISOString(), note: 'credenciales detectadas (publicación real pendiente de activar)' };
  }

  // MODO SIMULADO: no se postea nada de verdad; se registra como publicado de prueba.
  return { ok: true, simulated: true, at: new Date().toISOString() };
}

// Publica un post en todas sus redes destino. Devuelve { results, allOk, anyOk }.
export async function publishPost(post, connections) {
  const targets = Array.isArray(post.targets) ? post.targets : [];
  const results = {};
  for (const net of targets) {
    results[net] = await publishToNetwork(net, post, connections[net]);
  }
  const vals = Object.values(results);
  return {
    results,
    allOk: vals.length > 0 && vals.every(r => r.ok),
    anyOk: vals.some(r => r.ok),
  };
}
