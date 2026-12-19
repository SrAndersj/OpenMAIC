import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { Readable } from 'node:stream';

import { NextResponse } from 'next/server';

import { API_ERROR_CODES, apiError } from '@/lib/server/api-response';
import { resolvePresetBook } from '@/lib/books/server';

export const dynamic = 'force-dynamic';

/** The bytes of one preset book, for the page picker in the browser. */
export async function GET(_request: Request, context: { params: Promise<{ name: string }> }) {
  const { name } = await context.params;
  const full = await resolvePresetBook(decodeURIComponent(name));
  if (!full) return apiError(API_ERROR_CODES.ASSET_NOT_FOUND, 404, 'Book not found');
  const { size } = await stat(full);
  const body = Readable.toWeb(createReadStream(full)) as ReadableStream<Uint8Array>;
  return new NextResponse(body, {
    headers: {
      'content-type': 'application/pdf',
      'content-length': String(size),
      'cache-control': 'private, max-age=3600',
    },
  });
}
