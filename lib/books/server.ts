/**
 * Preset books: PDFs kept in a folder on the server (BOOKS_DIR, default
 * `./data/books`), listed in the course-material picker so a teacher can
 * start a lesson from a few pages of a textbook without uploading it again.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface PresetBook {
  /** File name inside the books folder; also the id used in URLs. */
  file: string;
  /** Display title: from books.json when given, else the file name. */
  title: string;
  /** Optional subject shown under the title (e.g. "Química orgánica"). */
  subject?: string;
  bytes: number;
}

interface BooksManifestEntry {
  file: string;
  title?: string;
  subject?: string;
}

export function booksDir(): string {
  const configured = process.env.BOOKS_DIR?.trim();
  return path.resolve(configured || path.join(process.cwd(), 'data', 'books'));
}

function titleFromFile(file: string): string {
  return file
    .replace(/\.pdf$/i, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function readManifest(dir: string): Promise<Map<string, BooksManifestEntry>> {
  try {
    const raw = JSON.parse(await fs.readFile(path.join(dir, 'books.json'), 'utf8')) as unknown;
    const list = Array.isArray(raw) ? raw : [];
    return new Map(
      list
        .filter(
          (e): e is BooksManifestEntry =>
            !!e && typeof e === 'object' && typeof (e as BooksManifestEntry).file === 'string',
        )
        .map((e) => [e.file, e]),
    );
  } catch {
    return new Map();
  }
}

export async function listPresetBooks(): Promise<PresetBook[]> {
  const dir = booksDir();
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const manifest = await readManifest(dir);
  const books: PresetBook[] = [];
  for (const file of entries) {
    if (!/\.pdf$/i.test(file) || file.startsWith('.')) continue;
    try {
      const stat = await fs.stat(path.join(dir, file));
      if (!stat.isFile()) continue;
      const meta = manifest.get(file);
      books.push({
        file,
        title: meta?.title?.trim() || titleFromFile(file),
        subject: meta?.subject?.trim() || undefined,
        bytes: stat.size,
      });
    } catch {
      // Skip files that vanish or cannot be read.
    }
  }
  return books.sort((a, b) => a.title.localeCompare(b.title, 'es'));
}

/**
 * Resolve a requested book file to its absolute path, or null. Only plain PDF
 * file names directly inside the books folder are accepted.
 */
export async function resolvePresetBook(name: string): Promise<string | null> {
  if (!name || name !== path.basename(name) || !/\.pdf$/i.test(name) || name.startsWith('.')) {
    return null;
  }
  const dir = booksDir();
  const full = path.join(dir, name);
  if (path.dirname(full) !== dir) return null;
  try {
    const stat = await fs.stat(full);
    return stat.isFile() ? full : null;
  } catch {
    return null;
  }
}

// ─── Saving uploads and cuts ─────────────────────────────────────────────────

/** Largest PDF saved to the library. */
export const MAX_SAVED_BOOK_BYTES = 300 * 1024 * 1024;

function safeBookName(name: string): string {
  const stem =
    path
      .basename(name)
      .replace(/\.pdf$/i, '')
      .normalize('NFC')
      .replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\.+/, '')
      .slice(0, 120) || 'documento';
  return `${stem}.pdf`;
}

/**
 * Save an uploaded PDF into the books folder so it is listed next time. The
 * same bytes under the same name are not written twice; another file with
 * that name gets " (2)", " (3)"… Returns the file name inside the folder.
 */
export async function savePresetBook(name: string, bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > MAX_SAVED_BOOK_BYTES) throw new Error('PDF too large');
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') {
    throw new Error('Not a PDF');
  }
  const dir = booksDir();
  await fs.mkdir(dir, { recursive: true });
  const base = safeBookName(name);
  const stem = base.replace(/\.pdf$/i, '');
  for (let n = 1; n < 1000; n++) {
    const file = n === 1 ? base : `${stem} (${n}).pdf`;
    const full = path.join(dir, file);
    try {
      const existing = await fs.readFile(full);
      if (Buffer.compare(existing, Buffer.from(bytes)) === 0) return file;
    } catch {
      await fs.writeFile(full, bytes, { flag: 'wx' });
      return file;
    }
  }
  throw new Error('Too many books with this name');
}

/** One saved cut: a whole page, or a box on it in page fractions (0–1). */
export interface SavedCut {
  page: number;
  rect?: { x: number; y: number; w: number; h: number };
}

const MAX_SAVED_CUTS = 200;

function cutsFile(hash: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  return path.join(booksDir(), '.recortes', `${hash}.json`);
}

/** Keep only well-formed cuts. */
export function cleanCuts(value: unknown): SavedCut[] {
  if (!Array.isArray(value)) return [];
  const unit = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  const out: SavedCut[] = [];
  for (const raw of value.slice(0, MAX_SAVED_CUTS)) {
    if (!raw || typeof raw !== 'object') continue;
    const { page, rect } = raw as { page?: unknown; rect?: unknown };
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 100_000) continue;
    if (rect === undefined || rect === null) {
      out.push({ page });
      continue;
    }
    const r = rect as Record<string, unknown>;
    if (![r.x, r.y, r.w, r.h].every(unit) || (r.w as number) <= 0 || (r.h as number) <= 0) {
      continue;
    }
    out.push({
      page,
      rect: { x: r.x as number, y: r.y as number, w: r.w as number, h: r.h as number },
    });
  }
  return out;
}

/** The cuts saved for the document with this SHA-256, or [] when none. */
export async function readSavedCuts(hash: string): Promise<SavedCut[]> {
  const file = cutsFile(hash);
  if (!file) return [];
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8')) as { cuts?: unknown };
    return cleanCuts(raw.cuts);
  } catch {
    return [];
  }
}

/** Save the cuts for the document with this SHA-256. */
export async function writeSavedCuts(hash: string, cuts: unknown): Promise<boolean> {
  const file = cutsFile(hash);
  if (!file) return false;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(
    tmp,
    JSON.stringify({ updatedAt: new Date().toISOString(), cuts: cleanCuts(cuts) }),
  );
  await fs.rename(tmp, file);
  return true;
}
