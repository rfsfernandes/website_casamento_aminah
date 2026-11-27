// Plano de mesas ("Mesas e lugares"), vindo do rsvpeventapp (packages/shared/src/seating.ts).
//
// Um só plano, guardado como JSON na tabela `mesas`. Tudo em metros:
//
//   room   os cantos da sala, por ordem (um polígono que se molda arrastando os cantos)
//   items  mesas (redonda, retangular, de honra) e elementos fixos (pista, palco, bar, buffet, entrada, pilar, outro)
//   seats  "<id da mesa>:<n.º do lugar>" → a pessoa sentada
//
// As pessoas são identificadas por resposta e ordem (r:<id da resposta>:<ordem>), para o lugar se manter
// quando o convidado altera a resposta (as pessoas são regravadas a cada alteração). Se a pessoa deixa de vir
// (disse que não, a resposta foi apagada, levou menos acompanhantes), o lugar fica marcado no editor.
import { env } from 'cloudflare:workers';
import { idadeLabel, IDADE_ADULTO } from './rsvp';
import type { Rsvp } from './db';

export const LIMITES_MESAS = { items: 150, points: 40, seats: 20, label: 40, coord: 200, minSize: 0.2, maxSize: 60, bytes: 200_000 };
/** Metros por lugar ao longo de uma mesa. */
const SEAT_SPACING = 0.6;

export const TIPOS_MESA = { round: 'Mesa redonda', rect: 'Mesa retangular', head: 'Mesa de honra' } as const;
export const TIPOS_ELEMENTO = { dance: 'Pista de dança', stage: 'Palco', bar: 'Bar', buffet: 'Buffet', door: 'Entrada', pillar: 'Pilar', other: 'Outro' } as const;
type TipoMesa = keyof typeof TIPOS_MESA;
type TipoElemento = keyof typeof TIPOS_ELEMENTO;

export interface ItemPlano {
  id: string;
  kind: TipoMesa | TipoElemento;
  /** Centro, em metros. */
  x: number;
  y: number;
  /** Tamanho, em metros. As mesas têm o tamanho dos seus lugares (tamanhoMesa); os elementos, o que se escolher. */
  w: number;
  h: number;
  /** Rotação em graus, no sentido dos ponteiros do relógio. */
  r: number;
  label: string;
  /** Só mesas. */
  seats?: number;
  /** Mesas retangulares: um lugar em cada ponta. */
  ends?: boolean;
}
export interface Plano {
  v: 1;
  room: [number, number][];
  items: ItemPlano[];
  seats: Record<string, string>;
}

export const eMesa = (k: string): k is TipoMesa => k in TIPOS_MESA;
const CHAVE_PESSOA = /^r:\d{1,12}:\d{1,2}$/;
const ID_ITEM = /^[a-z0-9]{4,16}$/;

/** Um plano novo, vazio: uma sala de 18 × 12 m. */
export const planoVazio = (): Plano => ({ v: 1, room: [[0, 0], [18, 0], [18, 12], [0, 12]], items: [], seats: {} });

/**
 * Tamanho de uma mesa a partir dos lugares. Redonda: cerca de 1,5 m de diâmetro para 8. Retangular: 0,6 m por lugar
 * em cada lado comprido. De honra: todos do mesmo lado, virados para a sala. (O editor tem a mesma fórmula: public/seating.js.)
 */
function tamanhoMesa(kind: TipoMesa, seats: number, ends = false): { w: number; h: number } {
  if (kind === 'round') {
    const d = r2(Math.max(0.8, 0.6 + seats * 0.11));
    return { w: d, h: d };
  }
  if (kind === 'head') return { w: r2(Math.max(0.8, seats * SEAT_SPACING)), h: 0.8 };
  const lado = Math.ceil(Math.max(0, seats - (ends ? 2 : 0)) / 2);
  return { w: r2(Math.max(0.8, lado * SEAT_SPACING)), h: 0.8 };
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown, min: number, max: number, dflt: number) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? r2(Math.min(max, Math.max(min, n))) : dflt;
};
const texto = (v: unknown, max: number) =>
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';

/** Seja o que for que o browser mande, um plano válido: limites aplicados, o que não se conhece fica de fora. */
export function limparPlano(raw: any): Plano {
  const L = LIMITES_MESAS, C = L.coord;
  const room = (Array.isArray(raw?.room) ? raw.room : [])
    .slice(0, L.points)
    .filter((p: unknown) => Array.isArray(p) && p.length === 2)
    .map((p: unknown[]) => [num(p[0], -C, C, 0), num(p[1], -C, C, 0)] as [number, number]);
  const plano: Plano = { v: 1, room: room.length >= 3 ? room : planoVazio().room, items: [], seats: {} };
  const ids = new Set<string>();
  for (const it of Array.isArray(raw?.items) ? raw.items.slice(0, L.items) : []) {
    const kind = String(it?.kind ?? '');
    if (!(kind in TIPOS_MESA) && !(kind in TIPOS_ELEMENTO)) continue;
    const id = String(it?.id ?? '');
    if (!ID_ITEM.test(id) || ids.has(id)) continue;
    ids.add(id);
    const base = {
      id,
      kind: kind as ItemPlano['kind'],
      x: num(it.x, -C, C, 0),
      y: num(it.y, -C, C, 0),
      r: ((Math.round(num(it.r, -3600, 3600, 0)) % 360) + 360) % 360,
      label: texto(it.label, L.label),
    };
    if (eMesa(kind)) {
      const seats = Math.round(num(it.seats, 1, L.seats, 8));
      const ends = kind === 'rect' && !!it.ends && seats >= 3;
      plano.items.push({ ...base, ...tamanhoMesa(kind, seats, ends), seats, ...(kind === 'rect' ? { ends } : {}) });
    } else {
      const w = num(it.w, L.minSize, L.maxSize, 1);
      plano.items.push({ ...base, w, h: kind === 'pillar' ? w : num(it.h, L.minSize, L.maxSize, 1) });
    }
  }
  // Lugares: só lugares que existem em mesas que existem, e cada pessoa num só lugar.
  const mesas = new Map(plano.items.filter((i) => eMesa(i.kind)).map((i) => [i.id, i.seats ?? 0]));
  const sentados = new Set<string>();
  for (const [lugar, pessoa] of Object.entries(raw?.seats && typeof raw.seats === 'object' ? raw.seats : {})) {
    const [t, n] = lugar.split(':');
    const max = mesas.get(t ?? '');
    if (max === undefined || !/^\d{1,2}$/.test(n ?? '') || Number(n) >= max) continue;
    if (typeof pessoa !== 'string' || !CHAVE_PESSOA.test(pessoa) || sentados.has(pessoa)) continue;
    sentados.add(pessoa);
    plano.seats[`${t}:${Number(n)}`] = pessoa;
  }
  return plano;
}

const db = () => (env as Env).DB;

export interface PlanoGuardado {
  plan: Plano;
  updatedAt: string | null;
}

/** O plano guardado, ou um vazio. */
export async function lerPlano(): Promise<PlanoGuardado> {
  const row = await db().prepare('SELECT plano, atualizado_em FROM mesas WHERE id = 1').first<{ plano: string; atualizado_em: string }>();
  if (!row) return { plan: planoVazio(), updatedAt: null };
  let plan: Plano;
  try {
    plan = limparPlano(JSON.parse(row.plano));
  } catch {
    plan = planoVazio();
  }
  return { plan, updatedAt: row.atualizado_em };
}

/**
 * Grava o plano. `base` é a versão de onde o editor partiu: se entretanto alguém gravou outra (outro separador,
 * o outro noivo), não se grava nada e volta "conflito", para ninguém perder trabalho sem dar por isso.
 */
export async function gravarPlano(plano: Plano, base: string | null): Promise<{ ok: true; updatedAt: string } | { ok: false }> {
  const json = JSON.stringify(plano);
  if (json.length > LIMITES_MESAS.bytes) throw new Error('plano demasiado grande');
  const agora = new Date().toISOString();
  const res =
    base === null
      ? await db()
          .prepare('INSERT INTO mesas (id, plano, atualizado_em) VALUES (1, ?1, ?2) ON CONFLICT (id) DO NOTHING')
          .bind(json, agora)
          .run()
      : await db()
          .prepare('UPDATE mesas SET plano = ?1, atualizado_em = ?2 WHERE id = 1 AND atualizado_em = ?3')
          .bind(json, agora, base)
          .run();
  return (res.meta?.changes ?? 0) > 0 ? { ok: true, updatedAt: agora } : { ok: false };
}

/** Nome de uma mesa: o que lhe deram, ou "Mesa <n>" pela ordem das mesas. */
export function nomeMesa(plano: Plano, mesa: ItemPlano): string {
  if (mesa.label) return mesa.label;
  return `Mesa ${plano.items.filter((i) => eMesa(i.kind)).indexOf(mesa) + 1}`;
}

/** Onde se senta cada pessoa: "r:<id>:<ordem>" → "Mesa 3 · lugar 2". */
export function lugaresPorPessoa(plano: Plano): Map<string, string> {
  const out = new Map<string, string>();
  for (const [lugar, pessoa] of Object.entries(plano.seats)) {
    const [t, n] = lugar.split(':');
    const mesa = plano.items.find((i) => i.id === t);
    if (mesa) out.set(pessoa, `${nomeMesa(plano, mesa)} · lugar ${Number(n) + 1}`);
  }
  return out;
}

export interface PessoaMesa {
  key: string;
  name: string;
  age: string | null;
  diets: string[];
  allergy: string;
}
export interface FamiliaMesa {
  key: string;
  label: string;
  status: 'yes';
  people: PessoaMesa[];
}

/** Quem o editor pode sentar: as respostas que vão, agrupadas por resposta (quem respondeu + acompanhantes). */
export function convidadosMesas(rows: Rsvp[]): FamiliaMesa[] {
  return rows
    .filter((r) => r.vai === 1 && r.pessoas.length)
    .slice()
    .sort((a, b) => a.criado_em.localeCompare(b.criado_em) || a.id - b.id)
    .map((r) => ({
      key: `r:${r.id}`,
      label: r.nome,
      status: 'yes' as const,
      people: r.pessoas.map((p) => ({
        key: `r:${r.id}:${p.ordem}`,
        name: p.nome.trim() || (p.ordem ? `Acompanhante ${p.ordem}` : r.nome),
        age: p.idade ? idadeLabel(p.idade) : null,
        diets: [],
        allergy: p.restricao === 1 ? p.restricao_qual || 'Restrição alimentar (sem detalhe)' : '',
      })),
    }));
}

/** A idade que não se mostra no editor (quem responde é sempre adulto). */
export const IDADE_ADULTO_LABEL = idadeLabel(IDADE_ADULTO);
