import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { listPresetBooks, resolvePresetBook } from '@/lib/books/server';
import { parsePageRanges, selectionFileName } from '@/lib/pdf/page-selection';

describe('page ranges', () => {
  it('parses ranges, single pages and reversed ranges within the book', () => {
    expect(parsePageRanges('45-48, 60;3 50–49', 55)).toEqual([3, 45, 46, 47, 48, 49, 50]);
    expect(parsePageRanges('0-2, abc, 999', 10)).toEqual([1, 2]);
  });

  it('names the selection after the book and its pages', () => {
    expect(
      selectionFileName('Organica Wade.pdf', [
        { page: 45 },
        { page: 46 },
        { page: 47 },
        { page: 60 },
      ]),
    ).toBe('Organica Wade p45-47,60.pdf');
  });
});

describe('preset books', () => {
  const original = process.env.BOOKS_DIR;
  afterEach(() => {
    process.env.BOOKS_DIR = original;
  });

  it('lists PDFs with titles from books.json and refuses paths outside the folder', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'books-'));
    process.env.BOOKS_DIR = dir;
    await writeFile(path.join(dir, 'organica_wade.pdf'), '%PDF-1.4');
    await writeFile(path.join(dir, 'general.pdf'), '%PDF-1.4');
    await writeFile(path.join(dir, 'notas.txt'), 'x');
    await mkdir(path.join(dir, 'sub.pdf'));
    await writeFile(
      path.join(dir, 'books.json'),
      JSON.stringify([{ file: 'general.pdf', title: 'Química general', subject: 'Química' }]),
    );
    const books = await listPresetBooks();
    expect(books.map((b) => b.title)).toEqual(['organica wade', 'Química general']);
    expect(books[1].subject).toBe('Química');
    expect(await resolvePresetBook('general.pdf')).toBe(path.join(dir, 'general.pdf'));
    expect(await resolvePresetBook('../general.pdf')).toBeNull();
    expect(await resolvePresetBook('notas.txt')).toBeNull();
    expect(await resolvePresetBook('sub.pdf')).toBeNull();
  });
});

describe('selection pdf', () => {
  it('copies whole pages in the chosen order', async () => {
    const { PDFDocument } = await import('pdf-lib');
    const { buildSelectionPdf, openPdf } = await import('@/lib/pdf/page-selection');
    const src = await PDFDocument.create();
    for (let i = 0; i < 5; i++) src.addPage([200 + i * 10, 300]);
    const bytes = await src.save();
    const doc = await openPdf(bytes);
    const out = await buildSelectionPdf(bytes, doc, [{ page: 4 }, { page: 2 }]);
    const result = await PDFDocument.load(out);
    expect(result.getPages().map((p) => p.getWidth())).toEqual([230, 210]);
  });
});
