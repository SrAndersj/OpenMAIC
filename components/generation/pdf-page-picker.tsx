'use client';

/**
 * Look at a PDF (an uploaded file or a preset book) and take from it what the
 * class should be about, like a snipping tool: the pages are dimmed, each
 * dragged box (a "cut") stays lit, and a whole page can be taken with one
 * click. Only the cuts and the chosen pages are attached as the material.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, FileCheck2, Loader2, Scissors, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'unpdf/pdfjs';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/lib/hooks/use-i18n';
import {
  MAX_SELECTED_PAGES,
  buildSelectionPdf,
  openPdf,
  parsePageRanges,
  selectionFileName,
  type PageRect,
  type PageSelection,
} from '@/lib/pdf/page-selection';
import { cn } from '@/lib/utils';

export interface PdfPickerSource {
  name: string;
  /** Either the bytes (an uploaded file) or a URL to fetch them from (a preset book). */
  file?: File;
  url?: string;
}

interface PdfPagePickerProps {
  source: PdfPickerSource | null;
  onClose: () => void;
  /** The cuts and pages as one PDF file, ready to attach. */
  onPick: (file: File) => void;
  /** Attach the original file unchanged (uploads only). */
  onUseWhole?: (file: File) => void;
}

interface Cut extends PageSelection {
  id: string;
}

let cutSeq = 0;
const newId = () => `cut-${++cutSeq}`;

/** Fired after an upload is saved to the books folder, so lists refresh. */
export const BOOKS_CHANGED_EVENT = 'openmaic:books-changed';

/** SHA-256 of the document's bytes: the key its cuts are saved under. */
async function documentHash(data: Uint8Array): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

function plainCuts(cuts: Cut[]): PageSelection[] {
  return cuts.map(({ page, rect }) => (rect ? { page, rect } : { page }));
}

async function saveCuts(hash: string, cuts: Cut[]): Promise<void> {
  try {
    await fetch(`/api/books/cuts/${hash}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cuts: plainCuts(cuts) }),
    });
  } catch {
    // Saving the cuts is a convenience; the class does not depend on it.
  }
}

/** Keep an uploaded PDF in the books folder, so it is listed next time. */
async function saveToLibrary(file: File): Promise<void> {
  try {
    const form = new FormData();
    form.append('pdf', file);
    const res = await fetch('/api/books', { method: 'POST', body: form });
    if (res.ok) window.dispatchEvent(new Event(BOOKS_CHANGED_EVENT));
  } catch {
    // Best effort.
  }
}

// ─── One page, rendered when it scrolls into view ───────────────────────────

interface PageViewProps {
  doc: PDFDocumentProxy;
  page: number;
  width: number;
  aspect: number;
  cuts: Cut[];
  wholeSelected: boolean;
  onAspect: (page: number, aspect: number) => void;
  onAddCut: (page: number, rect: PageRect) => void;
  onRemoveCut: (id: string) => void;
  onToggleWhole: (page: number) => void;
  labels: { takePage: string; pageTaken: string; remove: string; page: string };
  registerRef: (page: number, el: HTMLDivElement | null) => void;
}

function PageView({
  doc,
  page,
  width,
  aspect,
  cuts,
  wholeSelected,
  onAspect,
  onAddCut,
  onRemoveCut,
  onToggleWhole,
  labels,
  registerRef,
}: PageViewProps) {
  const holder = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  const [draft, setDraft] = useState<PageRect | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => e.isIntersecting && setVisible(true)),
      { rootMargin: '600px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !canvasRef.current || width <= 0) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    (async () => {
      const p = await doc.getPage(page);
      if (cancelled) return;
      const base = p.getViewport({ scale: 1 });
      onAspect(page, base.height / base.width);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const viewport = p.getViewport({ scale: (width / base.width) * dpr });
      const canvas = canvasRef.current!;
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const renderTask = p.render({ canvasContext: ctx, viewport, canvas } as never) as unknown as {
        cancel: () => void;
        promise: Promise<unknown>;
      };
      task = renderTask;
      await renderTask.promise.catch(() => undefined);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, doc, page, width, onAspect]);

  const frac = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      y: Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)),
    };
  };

  const height = width * aspect;
  const lit = draft ? [...cuts, { id: 'draft', page, rect: draft }] : cuts;

  return (
    <div
      ref={(el) => {
        holder.current = el;
        registerRef(page, el);
      }}
      data-page={page}
      className="relative mx-auto mb-6"
      style={{ width, height }}
    >
      <canvas
        ref={canvasRef}
        className={cn(
          'block size-full bg-white shadow-md',
          wholeSelected && 'ring-4 ring-violet-500',
        )}
      />
      {/* Snipping overlay: dim everything but the cuts (none when the whole page is taken). */}
      <div
        className="absolute inset-0 cursor-crosshair touch-none select-none"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = frac(e);
          setDraft(null);
        }}
        onPointerMove={(e) => {
          if (!start.current) return;
          const p = frac(e);
          const s = start.current;
          setDraft({
            x: Math.min(s.x, p.x),
            y: Math.min(s.y, p.y),
            w: Math.abs(p.x - s.x),
            h: Math.abs(p.y - s.y),
          });
        }}
        onPointerUp={() => {
          start.current = null;
          setDraft((d) => {
            if (d && d.w > 0.02 && d.h > 0.01) onAddCut(page, d);
            return null;
          });
        }}
      >
        {!wholeSelected && (
          <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden>
            <defs>
              <mask id={`m-${page}`}>
                <rect width="100%" height="100%" fill="white" />
                {lit.map((c) => (
                  <rect
                    key={c.id}
                    x={`${c.rect!.x * 100}%`}
                    y={`${c.rect!.y * 100}%`}
                    width={`${c.rect!.w * 100}%`}
                    height={`${c.rect!.h * 100}%`}
                    fill="black"
                  />
                ))}
              </mask>
            </defs>
            <rect width="100%" height="100%" fill="rgba(15,15,25,0.5)" mask={`url(#m-${page})`} />
          </svg>
        )}
        {lit.map((c) => (
          <div
            key={c.id}
            className="pointer-events-none absolute border-2 border-dashed border-white outline outline-1 outline-violet-600"
            style={{
              left: `${c.rect!.x * 100}%`,
              top: `${c.rect!.y * 100}%`,
              width: `${c.rect!.w * 100}%`,
              height: `${c.rect!.h * 100}%`,
            }}
          >
            {c.id !== 'draft' && (
              <button
                type="button"
                aria-label={labels.remove}
                onClick={() => onRemoveCut(c.id)}
                className="pointer-events-auto absolute -right-3 -top-3 flex size-6 items-center justify-center rounded-full bg-violet-600 text-white shadow hover:bg-violet-700"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs text-white">
        {labels.page} {page}
      </div>
      <button
        type="button"
        onClick={() => onToggleWhole(page)}
        className={cn(
          'absolute right-2 top-2 flex items-center gap-1 rounded-full px-3 py-1 text-xs font-medium shadow',
          wholeSelected
            ? 'bg-violet-600 text-white hover:bg-violet-700'
            : 'bg-white/90 text-gray-800 hover:bg-white',
        )}
      >
        {wholeSelected ? <Check className="size-3.5" /> : <FileCheck2 className="size-3.5" />}
        {wholeSelected ? labels.pageTaken : labels.takePage}
      </button>
    </div>
  );
}

// ─── Thumbnail rail ──────────────────────────────────────────────────────────

function Thumb({
  doc,
  page,
  active,
  marked,
  onClick,
}: {
  doc: PDFDocumentProxy;
  page: number;
  active: boolean;
  marked: boolean;
  onClick: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && setVisible(true)),
      {
        rootMargin: '300px 0px',
      },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !canvasRef.current) return;
    let task: { cancel: () => void; promise: Promise<unknown> } | null = null;
    let cancelled = false;
    (async () => {
      const p = await doc.getPage(page);
      if (cancelled) return;
      const base = p.getViewport({ scale: 1 });
      const viewport = p.getViewport({ scale: 180 / base.width });
      const c = canvasRef.current!;
      c.width = Math.ceil(viewport.width);
      c.height = Math.ceil(viewport.height);
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const renderTask = p.render({
        canvasContext: ctx,
        viewport,
        canvas: c,
      } as never) as unknown as {
        cancel: () => void;
        promise: Promise<unknown>;
      };
      task = renderTask;
      await renderTask.promise.catch(() => undefined);
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [visible, doc, page]);
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      className={cn(
        'relative mb-2 block w-full rounded border-2 bg-white p-0.5',
        active ? 'border-violet-500' : 'border-transparent hover:border-violet-200',
      )}
    >
      <canvas ref={canvasRef} className="block h-auto w-full min-h-16" />
      <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1 text-[10px] text-white">
        {page}
      </span>
      {marked && (
        <span className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-violet-600 text-white">
          <Scissors className="size-2.5" />
        </span>
      )}
    </button>
  );
}

// ─── Picker ──────────────────────────────────────────────────────────────────

export function PdfPagePicker({ source, onClose, onPick, onUseWhole }: PdfPagePickerProps) {
  const { t } = useI18n();
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [cuts, setCuts] = useState<Cut[]>([]);
  const [range, setRange] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [current, setCurrent] = useState(1);
  const [aspects, setAspects] = useState<Record<number, number>>({});
  const [viewWidth, setViewWidth] = useState(700);
  /** SHA-256 of the open document, once known; its cuts are saved under it. */
  const [docHash, setDocHash] = useState<string | null>(null);
  /** How many saved cuts were brought back when the document opened. */
  const [restored, setRestored] = useState(0);
  /** Cuts are saved only after the saved ones were loaded (or found missing). */
  const cutsLoaded = useRef(false);
  const scroller = useRef<HTMLDivElement>(null);
  const pageEls = useRef(new Map<number, HTMLDivElement>());

  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setBytes(null);
    setDoc(null);
    setCuts([]);
    setRange('');
    setAspects({});
    setCurrent(1);
    setError(null);
    setDocHash(null);
    setRestored(0);
    cutsLoaded.current = false;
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
        const first = await pdf.getPage(1);
        const vp = first.getViewport({ scale: 1 });
        setAspects({ 0: vp.height / vp.width });
        setBytes(data);
        setDoc(pdf);
        setPageCount(pdf.numPages);
        // Bring back the cuts saved for this same document, if any.
        const hash = await documentHash(data);
        if (cancelled) return;
        if (hash) {
          try {
            const res = await fetch(`/api/books/cuts/${hash}`);
            const body = res.ok ? ((await res.json()) as { cuts?: PageSelection[] }) : null;
            const saved = (body?.cuts ?? []).filter((c) => c.page >= 1 && c.page <= pdf.numPages);
            if (!cancelled && saved.length) {
              setCuts(saved.slice(0, MAX_SELECTED_PAGES).map((c) => ({ ...c, id: newId() })));
              setRestored(saved.length);
            }
          } catch {
            // No saved cuts.
          }
          if (cancelled) return;
          cutsLoaded.current = true;
          setDocHash(hash);
        }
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

  // Save the cuts as they change, so the same document opens with them.
  useEffect(() => {
    if (!docHash || !cutsLoaded.current) return;
    const timer = setTimeout(() => void saveCuts(docHash, cuts), 600);
    return () => clearTimeout(timer);
  }, [docHash, cuts]);

  // Fit pages to the viewer's width.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      setViewWidth(Math.max(280, Math.min(el.clientWidth - 48, 980))),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [doc]);

  // Which page is in view, for the thumbnail rail.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !doc) return;
    const onScroll = () => {
      const mid = el.scrollTop + el.clientHeight / 3;
      let best = 1;
      for (const [p, node] of pageEls.current) if (node.offsetTop <= mid && p > best) best = p;
      setCurrent((c) => (c === best ? c : best));
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [doc]);

  const onAspect = useCallback((page: number, aspect: number) => {
    setAspects((prev) =>
      Math.abs((prev[page] ?? 0) - aspect) < 1e-3 ? prev : { ...prev, [page]: aspect },
    );
  }, []);
  const registerRef = useCallback((page: number, el: HTMLDivElement | null) => {
    if (el) pageEls.current.set(page, el);
    else pageEls.current.delete(page);
  }, []);
  const addCut = useCallback((page: number, rect: PageRect) => {
    setCuts((prev) =>
      prev.length >= MAX_SELECTED_PAGES
        ? prev
        : [...prev.filter((c) => !(c.page === page && !c.rect)), { id: newId(), page, rect }],
    );
  }, []);
  const removeCut = useCallback(
    (id: string) => setCuts((prev) => prev.filter((c) => c.id !== id)),
    [],
  );
  const toggleWhole = useCallback((page: number) => {
    setCuts((prev) => {
      const has = prev.some((c) => c.page === page && !c.rect);
      // Taking the whole page replaces its cuts; untaking it leaves the page empty.
      return has
        ? prev.filter((c) => c.page !== page)
        : [...prev.filter((c) => c.page !== page), { id: newId(), page }].slice(
            0,
            MAX_SELECTED_PAGES,
          );
    });
  }, []);

  const cutsByPage = useMemo(() => {
    const m = new Map<number, Cut[]>();
    for (const c of cuts) m.set(c.page, [...(m.get(c.page) ?? []), c]);
    return m;
  }, [cuts]);

  const goTo = (page: number) => {
    pageEls.current.get(page)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const addRange = () => {
    const pages = parsePageRanges(range, pageCount);
    setCuts((prev) => {
      const next = prev.filter((c) => !pages.includes(c.page));
      return [...next, ...pages.map((page) => ({ id: newId(), page }))].slice(
        0,
        MAX_SELECTED_PAGES,
      );
    });
    setRange('');
    if (pages[0]) goTo(pages[0]);
  };

  const confirm = async () => {
    if (!bytes || !doc || !source || !cuts.length) return;
    setBusy(t('bookPicker.building'));
    try {
      const ordered = [...cuts].sort(
        (a, b) => a.page - b.page || (a.rect?.y ?? -1) - (b.rect?.y ?? -1),
      );
      if (docHash) await saveCuts(docHash, cuts);
      if (source.file) await saveToLibrary(source.file);
      const out = await buildSelectionPdf(bytes, doc, ordered);
      onPick(
        new File([out as BlobPart], selectionFileName(source.name, ordered), {
          type: 'application/pdf',
        }),
      );
    } catch {
      setError(t('bookPicker.error'));
    } finally {
      setBusy(null);
    }
  };

  const labels = {
    takePage: t('bookPicker.takePage'),
    pageTaken: t('bookPicker.pageTaken'),
    remove: t('bookPicker.remove'),
    page: t('bookPicker.pageShort'),
  };
  const pagesTaken = cuts.filter((c) => !c.rect).length;
  const sectionsTaken = cuts.length - pagesTaken;
  const defaultAspect = aspects[0] ?? 1.3;

  return (
    <Dialog open={!!source} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[96vh] w-[98vw] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center gap-3 border-b px-4 py-3">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate">{source?.name}</DialogTitle>
            <DialogDescription className="text-xs">{t('bookPicker.cropHint')}</DialogDescription>
            {restored > 0 && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400" role="status">
                {t('bookPicker.restoredCuts', { count: restored })}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Input
              className="h-8 w-40"
              value={range}
              placeholder={t('bookPicker.rangePlaceholder')}
              onChange={(e) => setRange(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && addRange()}
            />
            <Button size="sm" variant="outline" disabled={!doc || !range.trim()} onClick={addRange}>
              {t('bookPicker.takePages')}
            </Button>
          </div>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t('bookPicker.close')}
            onClick={onClose}
            disabled={!!busy}
          >
            <X />
          </Button>
        </div>

        {/* Body: thumbnails + document */}
        <div className="flex min-h-0 flex-1">
          <div className="hidden w-32 shrink-0 overflow-y-auto border-r bg-muted/40 p-2 md:block">
            {doc &&
              Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => (
                <Thumb
                  key={p}
                  doc={doc}
                  page={p}
                  active={p === current}
                  marked={cutsByPage.has(p)}
                  onClick={() => goTo(p)}
                />
              ))}
          </div>
          <div
            ref={scroller}
            className="relative min-w-0 flex-1 overflow-y-auto bg-neutral-200 px-6 py-6 dark:bg-neutral-800"
          >
            {doc &&
              Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => (
                <PageView
                  key={p}
                  doc={doc}
                  page={p}
                  width={viewWidth}
                  aspect={aspects[p] ?? defaultAspect}
                  cuts={(cutsByPage.get(p) ?? []).filter((c) => c.rect)}
                  wholeSelected={(cutsByPage.get(p) ?? []).some((c) => !c.rect)}
                  onAspect={onAspect}
                  onAddCut={addCut}
                  onRemoveCut={removeCut}
                  onToggleWhole={toggleWhole}
                  labels={labels}
                  registerRef={registerRef}
                />
              ))}
            {busy && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/60 text-sm">
                <Loader2 className="mr-2 size-4 animate-spin" /> {busy}
              </div>
            )}
            {error && <p className="text-center text-sm text-red-600">{error}</p>}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
          <p className="flex-1 text-sm text-muted-foreground">
            {cuts.length === 0
              ? t('bookPicker.empty')
              : t('bookPicker.summary', { pages: pagesTaken, sections: sectionsTaken })}
          </p>
          {cuts.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setCuts([])} disabled={!!busy}>
              {t('bookPicker.clear')}
            </Button>
          )}
          {onUseWhole && source?.file && (
            <Button
              variant="outline"
              onClick={() => {
                void saveToLibrary(source.file!);
                onUseWhole(source.file!);
              }}
              disabled={!!busy}
            >
              {t('bookPicker.useWholeFile')}
            </Button>
          )}
          <Button onClick={confirm} disabled={!cuts.length || !!busy}>
            {busy && cuts.length ? <Loader2 className="animate-spin" /> : <Scissors />}
            {t('bookPicker.useSelection')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
