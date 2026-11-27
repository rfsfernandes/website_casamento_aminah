import type { APIRoute } from 'astro';
import { gravarPrazo } from '../../../lib/prazo';

export const prerender = false;

// Protegido pelo middleware (/api/admin/*): o prazo para confirmar, escolhido em /dashboard/partilhar.
export const POST: APIRoute = async ({ request, redirect }) => {
  const f = await request.formData();
  const ok = await gravarPrazo(String(f.get('data') ?? ''), String(f.get('hora') ?? ''));
  return redirect(`/dashboard/partilhar?prazo=${ok ? 'guardado' : 'invalido'}#prazo`, 303);
};
