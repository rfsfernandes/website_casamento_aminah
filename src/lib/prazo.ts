// Prazo para confirmar a presença ("Confirma até"), vindo do rsvpeventapp (packages/themes/src/deadline.ts).
//
// Os noivos escolhem a data (e, se quiserem, a hora) no dashboard; fica na tabela `config` (chave "prazo").
// Sem nada guardado vale o prazo original: 15 de julho de 2027, até ao fim do dia.
// A data e a hora são as de Portugal (Europe/Lisbon), seja qual for o fuso do convidado. Sem hora, conta o dia todo.
// Depois do prazo o convite continua online, mas o formulário dá lugar a uma mensagem e a API recusa respostas.
import { gravarConfig, lerConfig } from './seguranca';

const FUSO = 'Europe/Lisbon';
export const PRAZO_ORIGINAL = { data: '2027-07-15', hora: '' };

export interface Prazo {
  /** AAAA-MM-DD */
  data: string;
  /** HH:MM, ou "" (até ao fim do dia). */
  hora: string;
  /** O instante em que fecha (ms desde 1970). */
  ate: number;
}

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Minutos que Lisboa está à frente de UTC num instante (0 no inverno, 60 no verão). */
function desvioLisboa(ms: number): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: FUSO,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  const comoUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((comoUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** O prazo como instante. Sem hora = fim desse dia (00:00 do dia seguinte). */
export function instantePrazo(data: string, hora: string): number | null {
  if (!DATA.test(data)) return null;
  const [y, m, d] = data.split('-').map(Number);
  const [hh, mm] = HORA.test(hora) ? hora.split(':').map(Number) : [24, 0];
  const parede = Date.UTC(y, m - 1, d, hh, mm);
  if (Number.isNaN(parede) || new Date(Date.UTC(y, m - 1, d)).getUTCDate() !== d) return null;
  const t = parede - desvioLisboa(parede) * 60000;
  // Perto da mudança de hora, vale o desvio no instante real.
  return parede - desvioLisboa(t) * 60000;
}

export async function lerPrazo(): Promise<Prazo> {
  try {
    const v = JSON.parse((await lerConfig('prazo')) ?? 'null');
    const ate = v && instantePrazo(v.data, v.hora ?? '');
    if (ate) return { data: v.data, hora: HORA.test(v.hora ?? '') ? v.hora : '', ate };
  } catch {
    /* vale o original */
  }
  return { ...PRAZO_ORIGINAL, ate: instantePrazo(PRAZO_ORIGINAL.data, PRAZO_ORIGINAL.hora)! };
}

/** Grava o prazo. Devolve false se a data (ou a hora) não for válida. */
export async function gravarPrazo(data: string, hora: string): Promise<boolean> {
  const h = hora.trim();
  if (h && !HORA.test(h)) return false;
  if (!instantePrazo(data, h)) return false;
  await gravarConfig('prazo', JSON.stringify({ data, hora: h }));
  return true;
}

export const prazoPassou = (p: Prazo, agora = Date.now()) => agora >= p.ate;

/** As respostas estão fechadas? (para a API) */
export const confirmacoesFechadas = async (agora = Date.now()) => prazoPassou(await lerPrazo(), agora);

const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** "15 de julho de 2027" (e " às 18:00" se houver hora). */
export function textoPrazo(p: Pick<Prazo, 'data' | 'hora'>, comHora = true): string {
  const [y, m, d] = p.data.split('-').map(Number);
  return `${d} de ${MESES[m - 1]} de ${y}${comHora && p.hora ? ` às ${p.hora}` : ''}`;
}
