'use client';

/**
 * Choose pages, or sections of pages, of a PDF (an uploaded file or one of
 * the preset books) and attach just that selection as the course material.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Crop, FilePlus2, Loader2, Trash2 } from 'lucide-react';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/lib/hooks/use-i18n';
import {
  MAX_SELECTED_PAGES,
  buildSelectionPdf,
  openPdf,
  parsePageRanges,
  renderPageToCanvas,
  selectionFileName,
  type PageRect,
  type PageSelection,
} from '@/lib/pdf/page-selection';

export interface PdfPickerSource {
  name: string;
  /** Either the bytes (an uploaded file) or a URL to fetch them from (a preset book). */
  file?: File;
  url?: string;
}

interface PdfPagePickerProps {
  source: PdfPickerSource | null;
  onClose: () => void;
  /** The selection as one PDF file, ready to attach. */
  onPick: (file: File) => void;
  /** Attach the original file unchanged (uploads only). */
  onUseWhole?: (file: File) => void;
}

export function PdfPagePicker({ source, onClose, onPick, onUseWhole }: PdfPagePickerProps) {
  const { t } = useI18n();
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(1);
  const [range, setRange] = useState('');
  const [selections, setSelections] = useState<PageSelection[]>([]);
  const [rect, setRect] = useState<PageRect | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);

  // Load the PDF when the source changes.
  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setBytes(null);
    setDoc(null);
    setSelections([]);
    setRange('');
    setRect(null);
    setPage(1);
    setError(null);
    setBusy(t('bookPicker.loading'));
    (async () => {
      try {
        let data: Uint8Array;
        if (source.file) data = new Uint8Array(await source.file.arrayBuffer());
        else {
          const res = await fetch(source.url!);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          data = new Uint8Array(await res.arrayBuffer());
        }
        const pdf = await openPdf(data);
        if (cancelled) return;
        setBytes(data);
        setDoc(pdf);
        setPageCount(pdf.numPages);
      } catch {
        if (!cancelled) setError(t('bookPicker.error'));
      } finally {
        if (!cancelled) setBusy(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [source, t]);

  // Render the current page.
  useEffect(() => {
    if (!doc || !canvasRef.current) return;
    let cancelled = false;
    const canvas = canvasRef.current;
    renderPageToCanvas(doc, page, canvas, 1.4).catch(() => {
      if (!cancelled) setError(t('bookPicker.error'));
    });
    setRect(null);
    return () => {
      cancelled = true;
    };
  }, [doc, page, t]);

  const pointFraction = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)),
    };
  };

  const addSelections = useCallback((next: PageSelection[]) => {
    setSelections((prev) => [...prev, ...next].slice(0, MAX_SELECTED_PAGES));
  }, []);

  const addRange = () => {
    const pages = parsePageRanges(range, pageCount);
    if (pages.length) addSelections(pages.map((p) => ({ page: p })));
    setRange('');
  };

  const confirm = async () => {
    if (!bytes || !doc || !source || !selections.length) return;
    setBusy(t('bookPicker.building'));
    try {
      const out = await buildSelectionPdf(bytes, doc, selections);
      const file = new File([out as BlobPart], selectionFileName(source.name, selections), {
        type: 'application/pdf',
      });
      onPick(file);
    } catch {
      setError(t('bookPicker.error'));
    } finally {
      setBusy(null);
    }
  };

  const label = (s: PageSelection) =>
    s.rect
      ? t('bookPicker.sectionLabel', { page: s.page })
      : t('bookPicker.pageLabel', { page: s.page });

  return (
    <Dialog open={!!source} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-5xl w-[min(96vw,1100px)] max-h-[92vh] overflow-hidden grid-rows-[auto_minmax(0,1fr)_auto]">
        <DialogHeader>
          <DialogTitle>{t('bookPicker.title')}</DialogTitle>
          <DialogDescription>{source?.name}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_260px] min-h-0">
          <div className="flex flex-col min-h-0 gap-2">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t('bookPicker.prev')}
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft />
              </Button>
              <Input
                className="w-20 text-center"
                inputMode="numeric"
                value={String(page)}
                onChange={(e) => {
                  const n = parseInt(e.target.value, 10);
                  if (n >= 1 && n <= pageCount) setPage(n);
                }}
              />
              <span className="text-xs text-muted-foreground">
                {t('bookPicker.pageOf', { page, total: pageCount })}
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t('bookPicker.next')}
                disabled={page >= pageCount}
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
              >
                <ChevronRight />
              </Button>
              <div className="ml-auto flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!doc}
                  onClick={() => addSelections([{ page }])}
                >
                  <FilePlus2 /> {t('bookPicker.addPage')}
                </Button>
                <Button
                  size="sm"
                  disabled={!rect}
                  onClick={() => {
                    if (rect) addSelections([{ page, rect }]);
                    setRect(null);
                  }}
                >
                  <Crop /> {t('bookPicker.addSection')}
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{t('bookPicker.cropHint')}</p>
            <div className="overflow-auto min-h-0 rounded-lg border bg-muted/30 p-2">
              <div
                className="relative mx-auto w-fit cursor-crosshair select-none touch-none"
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragStart.current = pointFraction(e);
                  setRect(null);
                }}
                onPointerMove={(e) => {
                  if (!dragStart.current) return;
                  const p = pointFraction(e);
                  const s = dragStart.current;
                  setRect({
                    x: Math.min(s.x, p.x),
                    y: Math.min(s.y, p.y),
                    w: Math.abs(p.x - s.x),
                    h: Math.abs(p.y - s.y),
                  });
                }}
                onPointerUp={() => {
                  dragStart.current = null;
                  setRect((r) => (r && r.w > 0.02 && r.h > 0.01 ? r : null));
                }}
              >
                <canvas ref={canvasRef} className="block max-w-full h-auto shadow-sm" />
                {rect && (
                  <div
                    className="absolute border-2 border-violet-500 bg-violet-500/15 pointer-events-none"
                    style={{
                      left: `${rect.x * 100}%`,
                      top: `${rect.y * 100}%`,
                      width: `${rect.w * 100}%`,
                      height: `${rect.h * 100}%`,
                    }}
                  />
                )}
                {busy && (
                  <div className="absolute inset-0 flex items-center justify-center bg-background/60 text-sm">
                    <Loader2 className="mr-2 size-4 animate-spin" /> {busy}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-3 min-h-0">
            <div className="space-y-1">
              <p className="text-xs font-medium">{t('bookPicker.pages')}</p>
              <div className="flex gap-2">
                <Input
                  value={range}
                  placeholder={t('bookPicker.rangePlaceholder')}
                  onChange={(e) => setRange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') addRange();
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!doc || !range.trim()}
                  onClick={addRange}
                >
                  +
                </Button>
              </div>
            </div>
            <div className="space-y-1 min-h-0 flex flex-col">
              <p className="text-xs font-medium">{t('bookPicker.selection')}</p>
              {selections.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('bookPicker.empty')}</p>
              ) : (
                <ul className="space-y-1 overflow-y-auto max-h-72">
                  {selections.map((s, i) => (
                    <li
                      key={`${s.page}-${i}`}
                      className="flex items-center justify-between rounded-md border px-2 py-1 text-xs"
                    >
                      <button className="text-left hover:underline" onClick={() => setPage(s.page)}>
                        {label(s)}
                      </button>
                      <button
                        aria-label={t('bookPicker.remove')}
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => setSelections((prev) => prev.filter((_, j) => j !== i))}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {error && <p className="text-xs text-red-600">{error}</p>}
          </div>
        </div>

        <DialogFooter>
          {onUseWhole && source?.file && (
            <Button variant="ghost" onClick={() => onUseWhole(source.file!)} disabled={!!busy}>
              {t('bookPicker.useWholeFile')}
            </Button>
          )}
          <Button onClick={confirm} disabled={!selections.length || !!busy}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            {t('bookPicker.useSelection')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
