import { describe, expect, it } from 'vitest';

import { selectSourceExcerpt, withSourceGrounding } from '@/lib/server/generation/source-grounding';
import type { SceneOutline } from '@/lib/types/generation';

const outline = (over: Partial<SceneOutline> = {}): SceneOutline =>
  ({
    id: 's1',
    type: 'slide',
    title: 'Funciones del docente de preescolar',
    description: 'Qué hace el docente de preescolar',
    keyPoints: ['Experiencias basadas en el juego', 'Material pedagógico'],
    order: 1,
    ...over,
  }) as SceneOutline;

const filler = (topic: string, n: number) =>
  Array.from(
    { length: n },
    (_, i) => `Párrafo ${i} sobre ${topic} con detalles administrativos del concurso.`,
  ).join('\n\n');

describe('source grounding', () => {
  it('gives a short material whole', () => {
    expect(selectSourceExcerpt('Texto corto.', outline(), 1000)).toBe('Texto corto.');
  });

  it('picks the part of a long material that matches the scene', () => {
    const source = [
      filler('salarios y escalafón', 40),
      'Funciones específicas de los docentes de preescolar: generar experiencias basadas en el juego, la literatura y la exploración del medio; elaborar material pedagógico pertinente.',
      filler('directivos rurales', 40),
    ].join('\n\n');
    const excerpt = selectSourceExcerpt(source, outline(), 1500);
    expect(excerpt.length).toBeLessThanOrEqual(1500);
    expect(excerpt).toContain('docentes de preescolar');
  });

  it('adds the excerpt to the description, not to the key points', () => {
    const base = outline();
    const grounded = withSourceGrounding(base, 'El docente genera experiencias de juego.', 5000);
    expect(grounded.keyPoints).toEqual(base.keyPoints);
    expect(grounded.description).toContain('El docente genera experiencias de juego.');
    expect(grounded.description.startsWith(base.description)).toBe(true);
    expect(base.description).toBe('Qué hace el docente de preescolar');
  });

  it('leaves the outline alone without source text', () => {
    const base = outline();
    expect(withSourceGrounding(base, undefined, 5000)).toBe(base);
    expect(withSourceGrounding(base, '   ', 5000)).toBe(base);
  });
});
