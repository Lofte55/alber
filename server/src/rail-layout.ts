/**
 * Разметка пути по участкам — как его видит руководитель и диспетчер.
 * Формат (через «;» или с новой строки):  «2 Заход; весы; 5 Зона СВХ; 1 Пандус; стрелка; 1 Контейнерная площадка; 16»
 *  - «N подпись» — N мест под вагоны (подпись не обязательна);
 *  - «весы», «стрелка» — отметки без мест; любое другое слово без числа — тоже отметка (например, «переезд»).
 * Ёмкость пути при заданной разметке = сумма мест.
 */
export type Segment = { kind: 'SLOTS'; slots: number; label: string | null } | { kind: 'SCALE' | 'SWITCH' | 'MARK'; label: string };

export class LayoutError extends Error {}

export function parseLayout(text: string | null | undefined): Segment[] | null {
  if (!text || !text.trim()) return null;
  const out: Segment[] = [];
  for (const raw of text.split(/[;\n]/)) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    const m = /^(\d{1,3})\s*(?:мест[ао]?\s*)?(.*)$/i.exec(t);
    if (m) {
      const n = Number(m[1]);
      if (n < 1 || n > 200) throw new LayoutError(`«${t}»: число мест от 1 до 200`);
      out.push({ kind: 'SLOTS', slots: n, label: m[2].trim() || null });
    } else if (/^вес/i.test(t)) out.push({ kind: 'SCALE', label: t });
    else if (/^стрелк/i.test(t)) out.push({ kind: 'SWITCH', label: t });
    else if (t.length <= 60) out.push({ kind: 'MARK', label: t });
    else throw new LayoutError(`«${t.slice(0, 30)}…»: слишком длинная отметка`);
  }
  if (out.filter((s) => s.kind === 'SWITCH').length > 1) throw new LayoutError('На одном пути — не больше одной стрелки');
  if (!out.some((s) => s.kind === 'SLOTS')) throw new LayoutError('В разметке нет ни одного места под вагон');
  return out;
}

export const layoutSlots = (segs: Segment[]) => segs.reduce((s, x) => s + (x.kind === 'SLOTS' ? x.slots : 0), 0);
