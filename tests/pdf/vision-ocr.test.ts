import { describe, expect, it, vi, beforeEach } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { createCanvas } from '@napi-rs/canvas';

vi.mock('server-only', () => ({}));

const callLLM = vi.fn();
vi.mock('@/lib/ai/llm', () => ({ callLLM: (...args: unknown[]) => callLLM(...args) }));

const resolveStageModel = vi.fn();
vi.mock('@/lib/server/model-config/llm', () => ({
  resolveStageModel: (...args: unknown[]) => resolveStageModel(...args),
}));

import { isPageScanImage, parsePDF } from '@/lib/pdf/pdf-providers';
import { looksScanned } from '@/lib/pdf/vision-ocr';

/** A PDF whose pages are only pictures of text, like a scan. */
async function scannedPdf(pages: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const canvas = createCanvas(600, 800);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 600, 800);
    ctx.fillStyle = '#000';
    ctx.font = '32px sans-serif';
    ctx.fillText(`Química página ${i + 1}`, 40, 100);
    const png = await doc.embedPng(canvas.toBuffer('image/png'));
    const page = doc.addPage([600, 800]);
    page.drawImage(png, { x: 0, y: 0, width: 600, height: 800 });
  }
  return Buffer.from(await doc.save());
}

/** A scanned page with an OCR text layer, plus a page with a small real figure. */
async function ocrScanPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const img = (w: number, h: number) => {
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#888';
    ctx.fillRect(0, 0, w, h);
    return doc.embedPng(canvas.toBuffer('image/png'));
  };
  const words = 'Los docentes son profesionales de la educacion. '.repeat(8);
  const scan = doc.addPage([612, 792]);
  scan.drawImage(await img(1275, 1650), { x: 0, y: 0, width: 612, height: 792 });
  scan.drawText(words, { x: 20, y: 700, size: 4 });
  const figure = doc.addPage([612, 792]);
  figure.drawText(words, { x: 20, y: 700, size: 4 });
  figure.drawImage(await img(300, 200), { x: 100, y: 300, width: 300, height: 200 });
  return Buffer.from(await doc.save());
}

async function textPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  page.drawText('The mole is the SI unit of amount of substance. '.repeat(4), {
    x: 20,
    y: 700,
    size: 10,
  });
  return Buffer.from(await doc.save());
}

describe('vision OCR fallback for scanned PDFs', () => {
  beforeEach(() => {
    callLLM.mockReset();
    resolveStageModel.mockReset();
    resolveStageModel.mockResolvedValue({
      model: {},
      modelString: 'test:vision',
      serverManaged: true,
    });
    callLLM.mockImplementation(async (params: { messages: Array<{ content: unknown[] }> }) => {
      const [text, image] = params.messages[0].content as [
        { text: string },
        { type: string; image: Uint8Array },
      ];
      expect(image.type).toBe('image');
      expect(image.image.byteLength).toBeGreaterThan(1000);
      return { text: `OCR of ${text.text.split('.')[0]}` };
    });
  });

  it('detects an empty text layer', () => {
    expect(looksScanned('', 3)).toBe(true);
    expect(looksScanned('a'.repeat(500), 3)).toBe(false);
  });

  it('transcribes every page of a scanned PDF with the configured model', async () => {
    const result = await parsePDF({ providerId: 'unpdf' }, await scannedPdf(2));
    expect(callLLM).toHaveBeenCalledTimes(2);
    expect(result.text).toContain('OCR of Page 1 of 2');
    expect(result.text).toContain('OCR of Page 2 of 2');
    expect(result.metadata?.parser).toBe('unpdf+vision-ocr');
  });

  it('leaves a PDF with a text layer alone', async () => {
    const result = await parsePDF({ providerId: 'unpdf' }, await textPdf());
    expect(callLLM).not.toHaveBeenCalled();
    expect(result.text).toContain('mole');
    expect(result.metadata?.parser).toBe('unpdf');
  });

  it('drops whole-page scan photos already covered by the text layer, keeps figures', async () => {
    const result = await parsePDF({ providerId: 'unpdf' }, await ocrScanPdf());
    expect(callLLM).not.toHaveBeenCalled();
    const pages = (result.metadata?.pdfImages ?? []).map((img) => img.pageNumber);
    expect(pages).toEqual([2]);
    expect(result.images).toHaveLength(1);
  });

  it('tells a page scan from a figure', () => {
    expect(isPageScanImage(1275, 1650, 612, 792)).toBe(true);
    expect(isPageScanImage(1255, 1230, 612, 792)).toBe(true);
    expect(isPageScanImage(300, 200, 612, 792)).toBe(false);
    expect(isPageScanImage(1600, 600, 612, 792)).toBe(false);
  });

  it('keeps the unpdf result when no model is available', async () => {
    resolveStageModel.mockRejectedValue(new Error('slot unassigned'));
    const result = await parsePDF({ providerId: 'unpdf' }, await scannedPdf(1));
    expect(callLLM).not.toHaveBeenCalled();
    expect(result.metadata?.parser).toBe('unpdf');
  });
});
