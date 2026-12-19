/**
 * Build a small PDF from chosen pages, or chosen sections of pages, of a
 * larger PDF (a textbook), in the browser. The result is attached as an
 * ordinary course material, so the rest of the pipeline is unchanged.
 *
 * - Whole pages are copied as they are (text, images and vectors kept).
 * - A section of a page becomes one page holding a picture of that region
 *   (so structures and figures come through as images) plus the region's
 *   text written invisibly, so text extraction still reads it.
 */
import { PDFDocument, StandardFonts } from 'pdf-lib';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';

/** A region of a page as fractions of its width/height, origin top-left. */
export interface PageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PageSelection {
  /** 1-based page number. */
  page: number;
  rect?: PageRect;
}

export const MAX_SELECTED_PAGES = 60;

/** Parse "45-52, 60, 3" into sorted unique page numbers within 1..max. */
export function parsePageRanges(input: string, max: number): number[] {
  const pages = new Set<number>();
  for (const part of input.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!m) continue;
    let a = parseInt(m[1], 10);
    let b = m[2] ? parseInt(m[2], 10) : a;
    if (a > b) [a, b] = [b, a];
    for (let p = Math.max(1, a); p <= Math.min(max, b); p++) {
      pages.add(p);
      if (pages.size >= MAX_SELECTED_PAGES) break;
    }
  }
  return [...pages].sort((x, y) => x - y);
}

export async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  const { getDocumentProxy } = await import('unpdf');
  // pdf.js may transfer (detach) the buffer it is given: hand it a copy.
  return (await getDocumentProxy(bytes.slice())) as unknown as PDFDocumentProxy;
}

/** Render a page into a canvas at the given scale. */
export async function renderPageToCanvas(
  doc: PDFDocumentProxy,
  pageNumber: number,
  canvas: HTMLCanvasElement,
  scale: number,
): Promise<{ width: number; height: number }> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas } as never).promise;
  return { width: canvas.width, height: canvas.height };
}

// WinAnsi (Helvetica) cannot hold every character; keep the meaning where we can.
const CHAR_MAP: Record<string, string> = {
  α: 'alfa',
  β: 'beta',
  γ: 'gamma',
  δ: 'delta',
  ε: 'epsilon',
  λ: 'lambda',
  μ: 'mu',
  ν: 'nu',
  π: 'pi',
  σ: 'sigma',
  Δ: 'Delta',
  '→': '->',
  '⟶': '->',
  '←': '<-',
  '⇌': '<=>',
  '⇄': '<=>',
  '↔': '<->',
  '−': '-',
  '‐': '-',
  '⁺': '+',
  '⁻': '-',
  '·': '·',
  '≡': '=',
  '≈': '~',
  '≤': '<=',
  '≥': '>=',
};

function toWinAnsi(text: string, supported: Set<number>): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (supported.has(code)) out += ch;
    else if (CHAR_MAP[ch]) out += CHAR_MAP[ch];
    else if (code >= 0x2080 && code <= 0x2089) out += String(code - 0x2080);
    else if (code >= 0x2070 && code <= 0x2079) out += String(code - 0x2070);
    else if (/\s/.test(ch)) out += ' ';
    else out += '?';
  }
  return out;
}

interface TextItemLike {
  str: string;
  transform: number[];
  hasEOL?: boolean;
}

/** Text of the page that lies inside `rect`, in reading order. */
async function regionText(
  doc: PDFDocumentProxy,
  pageNumber: number,
  rect: PageRect,
): Promise<string> {
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items: Array<{ x: number; y: number; s: string }> = [];
  for (const raw of content.items as unknown[]) {
    const item = raw as TextItemLike;
    if (typeof item.str !== 'string' || !item.str.trim()) continue;
    const [vx, vy] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const fx = vx / viewport.width;
    const fy = vy / viewport.height;
    const margin = 0.005;
    if (
      fx >= rect.x - margin &&
      fx <= rect.x + rect.w + margin &&
      fy >= rect.y - margin &&
      fy <= rect.y + rect.h + margin * 3
    ) {
      items.push({ x: vx, y: vy, s: item.str });
    }
  }
  items.sort((a, b) => (Math.abs(a.y - b.y) < 3 ? a.x - b.x : a.y - b.y));
  const lines: string[] = [];
  let current: typeof items = [];
  for (const it of items) {
    if (current.length && Math.abs(current[current.length - 1].y - it.y) >= 3) {
      lines.push(current.map((c) => c.s).join(' '));
      current = [];
    }
    current.push(it);
  }
  if (current.length) lines.push(current.map((c) => c.s).join(' '));
  return lines.join('\n');
}

async function canvasToPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Could not encode the section image');
  return new Uint8Array(await blob.arrayBuffer());
}

/** Picture + invisible text of one page region, as a new page of `out`. */
async function appendSection(
  out: PDFDocument,
  doc: PDFDocumentProxy,
  sel: Required<PageSelection>,
): Promise<void> {
  const page = await doc.getPage(sel.page);
  const base = page.getViewport({ scale: 1 });
  // ~180 dpi: sharp enough for structures and small print.
  const scale = 2.5;
  const full = document.createElement('canvas');
  await renderPageToCanvas(doc, sel.page, full, scale);
  const sx = Math.round(sel.rect.x * full.width);
  const sy = Math.round(sel.rect.y * full.height);
  const sw = Math.max(1, Math.round(sel.rect.w * full.width));
  const sh = Math.max(1, Math.round(sel.rect.h * full.height));
  const crop = document.createElement('canvas');
  crop.width = sw;
  crop.height = sh;
  crop.getContext('2d')!.drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
  const png = await out.embedPng(await canvasToPng(crop));

  const widthPt = sel.rect.w * base.width;
  const heightPt = sel.rect.h * base.height;
  const newPage = out.addPage([widthPt, heightPt]);
  newPage.drawImage(png, { x: 0, y: 0, width: widthPt, height: heightPt });

  const text = await regionText(doc, sel.page, sel.rect);
  if (text.trim()) {
    const font = await out.embedFont(StandardFonts.Helvetica);
    const supported = new Set(font.getCharacterSet());
    const size = 4;
    let y = heightPt - size;
    for (const line of text.split('\n')) {
      const clean = toWinAnsi(line, supported).trim();
      if (!clean) continue;
      newPage.drawText(clean, { x: 1, y: Math.max(1, y), size, font, opacity: 0 });
      y -= size * 1.1;
    }
  }
}

export interface BuildSelectionOptions {
  onProgress?: (done: number, total: number) => void;
}

/** Build the selection PDF. Selections keep the order given. */
export async function buildSelectionPdf(
  bytes: Uint8Array,
  doc: PDFDocumentProxy,
  selections: PageSelection[],
  options: BuildSelectionOptions = {},
): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = await PDFDocument.create();
  let done = 0;
  for (const sel of selections.slice(0, MAX_SELECTED_PAGES)) {
    if (sel.page < 1 || sel.page > src.getPageCount()) continue;
    if (sel.rect) {
      await appendSection(out, doc, sel as Required<PageSelection>);
    } else {
      const [copied] = await out.copyPages(src, [sel.page - 1]);
      out.addPage(copied);
    }
    options.onProgress?.(++done, selections.length);
  }
  return out.save();
}

/** File name for the selection: "<book> p45-52.pdf". */
export function selectionFileName(sourceName: string, selections: PageSelection[]): string {
  const stem = sourceName.replace(/\.pdf$/i, '').slice(0, 80);
  const pages = [...new Set(selections.map((s) => s.page))].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j;
  }
  const label = parts.join(',').slice(0, 40);
  return `${stem} p${label}.pdf`;
}
