import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  cleanCuts,
  listPresetBooks,
  readSavedCuts,
  savePresetBook,
  writeSavedCuts,
} from '@/lib/books/server';

const pdf = (body: string) => new TextEncoder().encode(`%PDF-1.4\n${body}`);
const HASH = 'a'.repeat(64);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'books-'));
  process.env.BOOKS_DIR = dir;
});
afterEach(async () => {
  delete process.env.BOOKS_DIR;
  await rm(dir, { recursive: true, force: true });
});

describe('saving uploads to the books folder', () => {
  it('saves a PDF once and lists it', async () => {
    expect(await savePresetBook('Resolución cargos docentes.pdf', pdf('a'))).toBe(
      'Resolución cargos docentes.pdf',
    );
    expect(await savePresetBook('Resolución cargos docentes.pdf', pdf('a'))).toBe(
      'Resolución cargos docentes.pdf',
    );
    const books = await listPresetBooks();
    expect(books.map((b) => b.file)).toEqual(['Resolución cargos docentes.pdf']);
  });

  it('keeps a different file with the same name apart', async () => {
    await savePresetBook('libro.pdf', pdf('a'));
    expect(await savePresetBook('libro.pdf', pdf('b'))).toBe('libro (2).pdf');
  });

  it('refuses what is not a PDF and strips path parts from the name', async () => {
    await expect(savePresetBook('x.pdf', new TextEncoder().encode('hola'))).rejects.toThrow();
    expect(await savePresetBook('../../etc/passwd.pdf', pdf('a'))).toBe('passwd.pdf');
    expect(await readdir(dir)).toContain('passwd.pdf');
  });
});

describe('saved cuts', () => {
  it('saves and reads back the cuts of a document', async () => {
    const cuts = [{ page: 2 }, { page: 3, rect: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 } }];
    expect(await writeSavedCuts(HASH, cuts)).toBe(true);
    expect(await readSavedCuts(HASH)).toEqual(cuts);
  });

  it('returns no cuts for an unknown document or a bad hash', async () => {
    expect(await readSavedCuts('b'.repeat(64))).toEqual([]);
    expect(await readSavedCuts('../x')).toEqual([]);
    expect(await writeSavedCuts('../x', [{ page: 1 }])).toBe(false);
  });

  it('drops malformed cuts', () => {
    expect(
      cleanCuts([
        { page: 1 },
        { page: 0 },
        { page: 2.5 },
        { page: 3, rect: { x: 0, y: 0, w: 2, h: 0.5 } },
        { page: 4, rect: { x: 0, y: 0, w: 0, h: 0.5 } },
        'x',
      ]),
    ).toEqual([{ page: 1 }]);
  });
});
