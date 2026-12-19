import { apiSuccess } from '@/lib/server/api-response';
import { listPresetBooks } from '@/lib/books/server';

export const dynamic = 'force-dynamic';

/** Preset books available on this server (PDFs in BOOKS_DIR). */
export async function GET() {
  return apiSuccess({ books: await listPresetBooks() });
}
