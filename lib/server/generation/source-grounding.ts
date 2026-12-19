/**
 * Ground each scene in the source material.
 *
 * The outline step reads the material, but the scene steps (slide content,
 * teacher narration) only received the outline's title, description and key
 * points. With nothing but those lines, the model writes generic, shallow
 * explanations and fills gaps with topics the document never mentions.
 *
 * Here the part of the material that matches a scene is picked and appended to
 * the description the scene steps receive (not to the key points, which the
 * slide writer turns into text on the slide), with the instruction to explain
 * it in depth and not to add topics that are not in it. The stored outline is not
 * changed: only the copy given to the model carries the excerpt.
 */
import type { SceneOutline } from '@/lib/types/generation';

/** Most source characters given to the slide content step. */
export const CONTENT_SOURCE_CHARS = 12_000;
/** Most source characters given to the narration (actions) step. */
export const ACTIONS_SOURCE_CHARS = 8_000;

const CHUNK_CHARS = 900;

const STOPWORDS = new Set(
  (
    'para como esta este esto estos estas sobre entre desde hasta donde cuando cual cuales ' +
    'tiene tienen debe deben puede pueden segun todos todas cada otro otra otros otras ' +
    'that this with from have will what which their there about into than then them they ' +
    'also such these those were been being would could should'
  ).split(' '),
);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function terms(text: string): string[] {
  return normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w));
}

/** Cut the material into chunks of about CHUNK_CHARS, on paragraph or sentence breaks. */
function chunk(text: string): string[] {
  const pieces = text
    .split(/\n\s*\n|(?<=[.;:])\s+(?=[A-ZÁÉÍÓÚÑ0-9])/u)
    .map((p) => p.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current && current.length + piece.length + 1 > CHUNK_CHARS) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current} ${piece}` : piece;
    while (current.length > CHUNK_CHARS * 2) {
      chunks.push(current.slice(0, CHUNK_CHARS));
      current = current.slice(CHUNK_CHARS);
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/**
 * The part of `source` that best matches the scene, at most `maxChars`, in
 * the material's own order. A short material is given whole.
 */
export function selectSourceExcerpt(
  source: string,
  outline: Pick<SceneOutline, 'title' | 'description' | 'keyPoints'>,
  maxChars: number,
): string {
  const text = source.replace(/<!-- page \d+ -->/g, '').trim();
  if (!text) return '';
  if (text.length <= maxChars) return text;

  const query = new Set(
    terms([outline.title, outline.description, ...(outline.keyPoints ?? [])].join(' ')),
  );
  const chunks = chunk(text);
  const scored = chunks.map((c, index) => {
    const words = terms(c);
    let hits = 0;
    for (const w of words) if (query.has(w)) hits++;
    // Density, so one long chunk does not win by size alone.
    return { index, score: words.length ? hits / Math.sqrt(words.length) : 0 };
  });
  const picked = new Set<number>();
  let used = 0;
  for (const { index, score } of [...scored].sort((a, b) => b.score - a.score)) {
    if (score <= 0 && picked.size > 0) break;
    const length = chunks[index].length + 5;
    if (used + length > maxChars) continue;
    picked.add(index);
    used += length;
  }
  return [...picked]
    .sort((a, b) => a - b)
    .map((i) => chunks[i])
    .join('\n[…]\n');
}

const GROUNDING_HEADER =
  'MATERIAL FUENTE — base obligatoria de esta escena / SOURCE MATERIAL — mandatory basis of ' +
  'this scene. Explain it in depth, as an expert teacher would: precise definitions, every ' +
  'condition, requirement, number, article and exception the text gives, why each one ' +
  'matters, and concrete examples drawn from it. Use the document’s own terms. Do NOT add ' +
  'topics, facts or examples that are not supported by this text; if the text does not say ' +
  'something, do not make it up.';

/**
 * A copy of `outline` whose description ends with the matching source excerpt.
 * Returns the outline unchanged when there is no source text.
 */
export function withSourceGrounding<T extends SceneOutline>(
  outline: T,
  source: string | undefined,
  maxChars: number,
): T {
  if (!source?.trim()) return outline;
  const excerpt = selectSourceExcerpt(source, outline, maxChars);
  if (!excerpt) return outline;
  return {
    ...outline,
    description: `${outline.description ?? ''}\n\n${GROUNDING_HEADER}\n"""\n${excerpt}\n"""`,
  };
}
