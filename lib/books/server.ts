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
