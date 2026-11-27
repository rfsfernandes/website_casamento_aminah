import type { APIRoute } from 'astro';
import { LIMITES_MESAS, gravarPlano, limparPlano } from '../../../lib/mesas';

export const prerender = false;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

// Protegido pelo middleware (/api/admin/*). O editor (public/seating.js) grava o plano inteiro a cada alteração.
export const PUT: APIRoute = async ({ request }) => {
  const text = await request.text();
  if (text.length > LIMITES_MESAS.bytes * 1.5) return json({ error: 'O plano é demasiado grande para guardar.' }, 413);
  let body: { plan?: unknown; base?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: 'Pedido inválido.' }, 400);
  }
  const plano = limparPlano(body?.plan);
  if (JSON.stringify(plano).length > LIMITES_MESAS.bytes) return json({ error: 'O plano é demasiado grande para guardar.' }, 413);
  const res = await gravarPlano(plano, typeof body?.base === 'string' ? body.base : null);
  if (!res.ok) return json({ error: 'O plano foi alterado noutro sítio.', conflict: true }, 409);
  return json({ ok: true, updatedAt: res.updatedAt });
};
