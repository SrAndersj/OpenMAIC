import { apiError, apiSuccess, API_ERROR_CODES } from '@/lib/server/api-response';
import { readSavedCuts, writeSavedCuts } from '@/lib/books/server';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ hash: string }> };

/** The cuts saved for a document, by the SHA-256 of its bytes. */
export async function GET(_request: Request, context: Context) {
  const { hash } = await context.params;
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    return apiError(API_ERROR_CODES.INVALID_REQUEST, 400, 'Invalid document hash');
  }
  return apiSuccess({ cuts: await readSavedCuts(hash) });
}

/** Save the cuts made on a document. Body: { cuts: [{ page, rect? }] }. */
export async function PUT(request: Request, context: Context) {
  const { hash } = await context.params;
  let body: { cuts?: unknown };
  try {
    body = (await request.json()) as { cuts?: unknown };
  } catch {
    return apiError(API_ERROR_CODES.INVALID_REQUEST, 400, 'Expected JSON');
  }
  const ok = await writeSavedCuts(hash, Array.isArray(body.cuts) ? body.cuts : []);
  if (!ok) return apiError(API_ERROR_CODES.INVALID_REQUEST, 400, 'Invalid document hash');
  return apiSuccess({ saved: true });
}
