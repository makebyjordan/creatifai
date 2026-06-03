// Punto de entrada serverless para Vercel.
// Reutiliza la misma app Express (server/index.js); en Vercel no hace listen,
// Vercel invoca este handler por cada petición.
export { default } from '../server/index.js';
