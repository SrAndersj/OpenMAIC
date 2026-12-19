/**
 * Automatic OCR for scanned PDFs with the configured vision model.
 *
 * unpdf reads the text layer of a PDF. A scanned PDF (photos of pages) has
 * none, so unpdf returns an almost empty text and the classroom generation
 * fails with "no text". When that happens, each page is rendered to an image
 * (unpdf on the `@napi-rs/canvas` backend, as DeepSeek OCR already does) and
 * transcribed by the model assigned to the material slot (it inherits the
 * `llm` slot), so no extra OCR service or key is needed.
 *
 * Provider neutral: the model comes from the slot configuration, never from a
 * named vendor. Best effort: if no model is assigned or every page fails, the
 * caller keeps unpdf's original result.
 *
 * Tunable with env vars:
 * - PDF_VISION_OCR=off            turn the fallback off
 * - PDF_VISION_OCR_MAX_PAGES=60   most pages transcribed per document
 * - PDF_VISION_OCR_CONCURRENCY=3  pages transcribed at once
 */
import 'server-only';

import { createIsomorphicCanvasFactory, getDocumentProxy, renderPageAsImage } from 'unpdf';

import { callLLM } from '@/lib/ai/llm';
import { createLogger } from '@/lib/logger';

const log = createLogger('PDFVisionOCR');

const MAX_RENDER_EDGE_PX = 1800;
const DEFAULT_MAX_PAGES = 60;
const DEFAULT_CONCURRENCY = 3;
const PAGE_TIMEOUT_MS = 120_000;

const OCR_SYSTEM_PROMPT =
  'You are an OCR engine. Transcribe ALL the text visible in the page image, ' +
  'exactly as written, in its original language (do not translate). Keep the ' +
  'reading order. Use Markdown for headings, lists and tables. Write chemical ' +
  'and math formulas in LaTeX ($...$). Describe a figure in one short line in ' +
  'square brackets only if it carries information. Output only the transcription, ' +
  'with no comments. If the page has no text, output nothing.';

function envInt(name: string, fallback: number): number {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function visionOcrEnabled(): boolean {
  return (process.env.PDF_VISION_OCR ?? '').trim().toLowerCase() !== 'off';
}

/**
 * Whether unpdf's text looks like a scanned PDF: almost no characters for
 * the number of pages it has.
 */
export function looksScanned(text: string, pageCount: number): boolean {
  const chars = text.replace(/\s+/g, '').length;
  return chars < Math.max(40, 25 * Math.max(1, pageCount));
}

export interface VisionOcrResult {
  text: string;
  pagesRead: number;
  pagesFailed: number;
  pagesSkipped: number;
  modelString?: string;
}

async function mapLimited<T>(
  items: T[],
  limit: number,
  run: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await run(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Transcribe a PDF's pages with the configured vision model. Returns null when
 * no model can be used (none assigned, no key): the caller keeps its text.
 */
export async function ocrPdfWithVisionModel(
  pdfBuffer: Buffer,
  signal?: AbortSignal,
): Promise<VisionOcrResult | null> {
  if (!visionOcrEnabled()) return null;

  let resolved;
  try {
    // Imported lazily: the model configuration is server state the PDF layer
    // only needs for this fallback.
    const { resolveStageModel } = await import('@/lib/server/model-config/llm');
    resolved = await resolveStageModel({ stage: 'material-chapters', workspaceId: null });
  } catch (error) {
    log.warn(
      'Scanned PDF detected but no model is available for OCR; keeping the text layer.',
      error instanceof Error ? error.message : error,
    );
    return null;
  }

  const canvasImport = () => import('@napi-rs/canvas');
  const CanvasFactory = await createIsomorphicCanvasFactory(canvasImport);
  const pdf = await getDocumentProxy(new Uint8Array(pdfBuffer), { CanvasFactory });

  const maxPages = envInt('PDF_VISION_OCR_MAX_PAGES', DEFAULT_MAX_PAGES);
  const concurrency = envInt('PDF_VISION_OCR_CONCURRENCY', DEFAULT_CONCURRENCY);
  const total = pdf.numPages;
  const pageNumbers = Array.from({ length: Math.min(total, maxPages) }, (_, i) => i + 1);
  const texts = new Map<number, string>();
  let failed = 0;

  log.info(
    `Scanned PDF: transcribing ${pageNumbers.length}/${total} page(s) with ${resolved.modelString}`,
  );

  try {
    await mapLimited(pageNumbers, concurrency, async (pageNumber) => {
      signal?.throwIfAborted();
      try {
        const page = await pdf.getPage(pageNumber);
        const { width, height } = page.getViewport({ scale: 1 });
        const scale = Math.min(3, MAX_RENDER_EDGE_PX / Math.max(width, height, 1));
        const png = await renderPageAsImage(pdf, pageNumber, { canvasImport, scale });

        const timeout = AbortSignal.timeout(PAGE_TIMEOUT_MS);
        const result = await callLLM(
          {
            model: resolved.model,
            system: OCR_SYSTEM_PROMPT,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: `Page ${pageNumber} of ${total}. Transcribe it.` },
                  { type: 'image', image: new Uint8Array(png), mediaType: 'image/png' },
                ],
              },
            ],
            temperature: 0,
            maxOutputTokens: 8_192,
            abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          },
          'pdf-vision-ocr',
          { retries: 1 },
          resolved.thinkingConfig,
          { serverManaged: resolved.serverManaged },
        );
        const text = result.text.trim();
        if (text) texts.set(pageNumber, text);
      } catch (error) {
        signal?.throwIfAborted();
        failed++;
        log.warn(
          `OCR failed on page ${pageNumber}:`,
          error instanceof Error ? error.message : error,
        );
      }
    });
  } finally {
    await pdf.destroy().catch(() => undefined);
  }

  const text = pageNumbers
    .filter((n) => texts.has(n))
    .map((n) => `<!-- page ${n} -->\n${texts.get(n)}`)
    .join('\n\n');

  log.info(
    `Scanned PDF OCR done: ${texts.size} page(s) with text, ${failed} failed, ${total - pageNumbers.length} skipped`,
  );

  return {
    text,
    pagesRead: texts.size,
    pagesFailed: failed,
    pagesSkipped: total - pageNumbers.length,
    modelString: resolved.modelString,
  };
}
