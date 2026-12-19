import { apiError, apiSuccess, API_ERROR_CODES } from '@/lib/server/api-response';
import { listPresetBooks, MAX_SAVED_BOOK_BYTES, savePresetBook } from '@/lib/books/server';

export const dynamic = 'force-dynamic';

/** Preset books available on this server (PDFs in BOOKS_DIR). */
export async function GET() {
  return apiSuccess({ books: await listPresetBooks() });
}

/** Save an uploaded PDF into the books folder, so it is listed next time. */
export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return apiError(API_ERROR_CODES.INVALID_REQUEST, 400, 'Expected multipart form data');
  }
  const pdf = form.get('pdf');
  if (!(pdf instanceof File)) {
    return apiError(API_ERROR_CODES.MISSING_REQUIRED_FIELD, 400, 'Missing pdf file');
  }
  if (pdf.size > MAX_SAVED_BOOK_BYTES) {
    return apiError(API_ERROR_CODES.INVALID_REQUEST, 413, 'PDF too large');
  }
  try {
    const file = await savePresetBook(pdf.name, new Uint8Array(await pdf.arrayBuffer()));
    return apiSuccess({ file });
  } catch (error) {
    return apiError(
      API_ERROR_CODES.INVALID_REQUEST,
      400,
      error instanceof Error ? error.message : 'Could not save the PDF',
    );
  }
}
