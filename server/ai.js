// ─────────────────────────────────────────────────────────────────────────────
// Proxy de IA — toda la lógica que antes vivía en el navegador, ahora en el
// servidor. Las API keys se leen de process.env (.env) y NUNCA se envían al
// cliente. El frontend solo llama a /api/ai/* con prompts y opciones.
//
// Trasladado casi 1:1 desde brandforge-ai-studio_9.html:
//   callGemini / callOpenAIText / callAnthropic / parseJson / genImage / genLogos*
// ─────────────────────────────────────────────────────────────────────────────

const GEMINI_KEY = () => process.env.GEMINI_API_KEY || '';
const OPENAI_KEY = () => process.env.OPENAI_API_KEY || '';
const ANTHROPIC_KEY = () => process.env.ANTHROPIC_API_KEY || '';

export function keyStatus() {
  return {
    gemini: !!GEMINI_KEY(),
    openai: !!OPENAI_KEY(),
    anthropic: !!ANTHROPIC_KEY(),
  };
}

// ── parseJson robusto (limpia markdown y extrae el objeto/array) ─────────────
export function parseJson(t) {
  let s = (t || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  const c = s.indexOf('['), d = s.lastIndexOf(']');
  if (a !== -1 && (c === -1 || a < c)) s = s.slice(a, b + 1);
  else if (c !== -1) s = s.slice(c, d + 1);
  try { return JSON.parse(s); }
  catch { throw new Error('La IA devolvió una respuesta incompleta. Reinténtalo o usa menos formatos.'); }
}

// ── Router de texto ──────────────────────────────────────────────────────────
// args: { system, prompt, json, image:{media,data}, provider, model }
export async function callText(args) {
  const provider = args.provider || 'gemini';
  if (provider === 'gemini') return callGemini(args);
  if (provider === 'openai') return callOpenAIText(args);
  if (provider === 'anthropic') return callAnthropic(args);
  throw new Error('Proveedor de texto desconocido: ' + provider);
}

async function callGemini({ system, prompt, json = false, image = null, model }) {
  const key = GEMINI_KEY();
  if (!key) throw new Error('Falta GEMINI_API_KEY en el .env del servidor');
  const textModel = model || 'gemini-2.5-flash';
  const parts = [];
  if (image) parts.push({ inline_data: { mime_type: image.media, data: image.data } });
  parts.push({ text: prompt });
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.85, maxOutputTokens: 8192 },
  };
  // gemini-2.5-* es "thinking": sin esto, el razonamiento consume el presupuesto
  // de tokens y el JSON vuelve cortado ("Unexpected end of JSON input").
  if (textModel.includes('2.5')) body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
  if (json) body.generationConfig.responseMimeType = 'application/json';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${textModel}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || ('Gemini ' + res.status));
  const cand = (data.candidates || [])[0];
  if (cand && cand.finishReason === 'SAFETY') throw new Error('Bloqueado por filtros de seguridad de Gemini');
  const text = (((cand || {}).content || {}).parts || []).map(p => p.text || '').join('').trim();
  if (cand && cand.finishReason === 'MAX_TOKENS' && !text)
    throw new Error('La respuesta se cortó. Prueba con menos formatos o el modelo gemini-2.5-pro.');
  if (!text) throw new Error('Respuesta vacía de Gemini (revisa modelo/clave)');
  return json ? parseJson(text) : text;
}

async function callOpenAIText({ system, prompt, json = false, image = null, model }) {
  const key = OPENAI_KEY();
  if (!key) throw new Error('Falta OPENAI_API_KEY en el .env del servidor');
  const userContent = image
    ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:${image.media};base64,${image.data}` } }]
    : prompt;
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini',
      messages: [{ role: 'system', content: system }, { role: 'user', content: userContent }],
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  const text = (((data.choices || [])[0] || {}).message || {}).content || '';
  return json ? parseJson(text) : text;
}

async function callAnthropic({ system, prompt, json = false, image = null, model }) {
  const key = ANTHROPIC_KEY();
  if (!key) throw new Error('Falta ANTHROPIC_API_KEY en el .env del servidor');
  const content = [];
  if (image) content.push({ type: 'image', source: { type: 'base64', media_type: image.media, data: image.data } });
  content.push({ type: 'text', text: prompt });
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: model || 'claude-sonnet-4-20250514',
      max_tokens: 1500,
      system,
      messages: [{ role: 'user', content }],
    }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || 'Error de Anthropic');
  const text = (data.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n').trim();
  return json ? parseJson(text) : text;
}

// ── Generación de imágenes ───────────────────────────────────────────────────
// args: { prompt, aspect, provider, model, images }
//   images: [{ media, data(base64) }]  →  imágenes de entrada (logo, texto de
//   marca, fondo, referencias de diseño). Si vienen, se genera "imagen a imagen"
//   (el modelo compone usándolas); si no, generación normal de texto a imagen.
// Devuelve un data URL.
export async function genImage({ prompt, aspect, provider, model, images }) {
  const imgs = Array.isArray(images) ? images.filter(im => im && im.data) : [];

  if (provider === 'openai') {
    const key = OPENAI_KEY();
    if (!key) throw new Error('Falta OPENAI_API_KEY en el .env del servidor');
    const sizeMap = { square: '1024x1024', portrait: '1024x1536', landscape: '1536x1024' };
    // Con imágenes de entrada → edición multi-imagen (images.edits).
    if (imgs.length) {
      const fd = new FormData();
      fd.append('model', 'gpt-image-1');
      for (const im of imgs) {
        fd.append('image[]', new Blob([Buffer.from(im.data, 'base64')], { type: im.media || 'image/png' }), 'ref.png');
      }
      fd.append('prompt', (prompt || '').slice(0, 30000));
      fd.append('size', sizeMap[aspect] || '1024x1024');
      const res = await fetch('https://api.openai.com/v1/images/edits', {
        method: 'POST', headers: { 'Authorization': 'Bearer ' + key }, body: fd,
      });
      const data = await res.json();
      if (data.error) throw new Error(data.error.message);
      const d = (data.data || [])[0] || {};
      if (d.b64_json) return 'data:image/png;base64,' + d.b64_json;
      if (d.url) return d.url;
      throw new Error('sin imagen en respuesta');
    }
    const res = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({ model: 'gpt-image-1', prompt: (prompt || '').slice(0, 30000), size: sizeMap[aspect] || '1024x1024', n: 1 }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error.message);
    const d = (data.data || [])[0] || {};
    if (d.b64_json) return 'data:image/png;base64,' + d.b64_json;
    if (d.url) return d.url;
    throw new Error('sin imagen en respuesta');
  }

  // gemini — admite varias imágenes de entrada como partes inline_data.
  const key = GEMINI_KEY();
  if (!key) throw new Error('Falta GEMINI_API_KEY en el .env del servidor');
  const imgModel = model || 'gemini-2.5-flash-image';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${imgModel}:generateContent`;
  const parts = [];
  for (const im of imgs) parts.push({ inline_data: { mime_type: im.media || 'image/png', data: im.data } });
  parts.push({ text: prompt });
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  const rparts = ((((data.candidates || [])[0] || {}).content) || {}).parts || [];
  const p = rparts.find(x => x.inline_data || x.inlineData);
  const inl = p && (p.inline_data || p.inlineData);
  if (inl && inl.data) return 'data:' + (inl.mime_type || inl.mimeType || 'image/png') + ';base64,' + inl.data;
  throw new Error('sin imagen');
}

// ── Generación de logos a partir de una imagen de referencia ─────────────────
// args: { refImage: dataURL, provider, model }  →  devuelve array de data URLs
export async function genLogos({ refImage, provider, model }) {
  if (provider === 'openai') return genLogosOpenAI(refImage);
  return genLogosGemini(refImage, model);
}

async function genLogosGemini(refDataUrl, model) {
  const key = GEMINI_KEY();
  if (!key) throw new Error('Falta GEMINI_API_KEY en el .env del servidor');
  const imgModel = model || 'gemini-2.5-flash-image';
  const [meta, b64] = (refDataUrl || '').split(',');
  const media = (meta.match(/data:(.*?);/) || [])[1] || 'image/png';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${imgModel}:generateContent`;
  // Gemini genera 1 imagen por llamada → pedimos 4 variantes en paralelo.
  const variants = ['variant A', 'variant B', 'variant C', 'variant D'];
  const results = await Promise.allSettled(variants.map(async (variant) => {
    const prompt = `Design a clean, professional brand logo (${variant}) inspired by the reference image's colors and theme. Simple, memorable, vector-like, centered on a plain solid background, no extra words or watermark.`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ inline_data: { mime_type: media, data: b64 } }, { text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      }),
    });
    const data = await res.json();
    if (data.error) throw new Error(data.error.message);
    const parts = ((((data.candidates || [])[0] || {}).content) || {}).parts || [];
    const p = parts.find(x => x.inline_data || x.inlineData);
    const inl = p && (p.inline_data || p.inlineData);
    if (inl && inl.data) return 'data:' + (inl.mime_type || inl.mimeType || 'image/png') + ';base64,' + inl.data;
    throw new Error('sin imagen');
  }));
  const logos = results.filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!logos.length) throw new Error('No se pudo generar ningún logo');
  return logos;
}

async function genLogosOpenAI(refDataUrl) {
  const key = OPENAI_KEY();
  if (!key) throw new Error('Falta OPENAI_API_KEY en el .env del servidor');
  const blob = await (await fetch(refDataUrl)).blob();
  const fd = new FormData();
  fd.append('model', 'gpt-image-1');
  fd.append('image', blob, 'ref.png');
  fd.append('prompt', 'Design a clean, modern, professional brand logo inspired by this reference. Simple, memorable, vector-style, centered on a plain background, no extra words or watermark.');
  fd.append('size', '1024x1024');
  fd.append('n', '4');
  const res = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { 'Authorization': 'Bearer ' + key }, body: fd });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message);
  return (data.data || []).map(d => 'data:image/png;base64,' + d.b64_json);
}
