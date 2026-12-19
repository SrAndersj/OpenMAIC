'use client';

/**
 * "Fix chemistry": on the current slide, pick a reaction or structure that is
 * wrong, say what is wrong, and the model redraws just that drawing.
 */
import { useEffect, useMemo, useState } from 'react';
import { FlaskConical, Loader2 } from 'lucide-react';
import { extractChemSpec } from '@openmaic/generation/browser';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/hooks/use-i18n';
import { withAssetUrl } from '@/lib/media/use-asset-url';
import { useStageStore } from '@/lib/store';
import type { SlideContent } from '@/lib/types/stage';
import { cn } from '@/lib/utils';

interface ChemDrawing {
  elementId: string;
  /** What the dialog shows: the image as the slide has it. */
  preview: string;
  spec: unknown;
}

function decodeDataUri(src: string): string | null {
  const m = src.match(/^data:image\/svg\+xml(;charset=[^;,]+)?(;base64)?,([\s\S]*)$/);
  if (!m) return null;
  try {
    if (m[2]) {
      const bin = atob(m[3]);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(m[3]);
  } catch {
    return null;
  }
}

async function readSvgText(src: string): Promise<{ text: string; preview: string } | null> {
  if (src.startsWith('data:')) {
    const text = decodeDataUri(src);
    return text ? { text, preview: src } : null;
  }
  // An asset reference or URL: fetch the bytes it resolves to.
  return withAssetUrl(src, async (url) => {
    if (!url) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.includes('<svg')) return null;
    return {
      text,
      preview: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`,
    };
  }).catch(() => null);
}

/** Plain text of the slide, to give the model the lesson's context. */
function slideText(content: SlideContent): string {
  return content.canvas.elements
    .map((el) => {
      const raw = (el as { content?: unknown; text?: unknown }).content;
      return typeof raw === 'string' ? raw.replace(/<[^>]+>/g, ' ') : '';
    })
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function ChemFixButton({ compact = false }: { compact?: boolean }) {
  const { t, locale } = useI18n();
  const sceneId = useStageStore((s) => s.currentSceneId);
  const scene = useStageStore((s) => s.scenes.find((sc) => sc.id === s.currentSceneId));
  const content = scene?.type === 'slide' ? (scene.content as SlideContent) : null;
  const imageSrcs = useMemo(
    () =>
      (content?.canvas.elements ?? [])
        .filter((el) => el.type === 'image' && typeof (el as { src?: unknown }).src === 'string')
        .map((el) => ({ id: el.id, src: (el as { src: string }).src })),
    [content],
  );

  const [drawings, setDrawings] = useState<ChemDrawing[]>([]);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Find the chem drawings on this slide (SVGs that carry their spec).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const found: ChemDrawing[] = [];
      for (const img of imageSrcs) {
        if (!img.src.startsWith('data:image/svg') && img.src.startsWith('data:')) continue;
        const svg = await readSvgText(img.src);
        const spec = svg ? extractChemSpec(svg.text) : null;
        if (svg && spec) found.push({ elementId: img.id, preview: svg.preview, spec });
      }
      if (!cancelled) {
        setDrawings(found);
        setSelected((prev) =>
          prev && found.some((d) => d.elementId === prev) ? prev : (found[0]?.elementId ?? null),
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [imageSrcs]);

  if (!content || !sceneId || drawings.length === 0) return null;

  const submit = async () => {
    const drawing = drawings.find((d) => d.elementId === selected);
    if (!drawing || !feedback.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/chem/fix', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spec: drawing.spec,
          feedback,
          context: slideText(content),
          language: locale,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        success?: boolean;
        src?: string;
        width?: number;
        height?: number;
        error?: string;
      } | null;
      if (!res.ok || !body?.success || !body.src || !body.width || !body.height) {
        throw new Error(body?.error || `HTTP ${res.status}`);
      }
      // Re-read the scene: it may have changed while the model worked.
      const current = useStageStore.getState().scenes.find((sc) => sc.id === sceneId);
      if (current?.type !== 'slide') return;
      const slide = current.content as SlideContent;
      const elements = slide.canvas.elements.map((el) => {
        if (el.id !== drawing.elementId || el.type !== 'image') return el;
        // Fit the new drawing inside the old box, centred, as generation does.
        const scale = Math.min(el.width / body.width!, el.height / body.height!, 2);
        const width = Math.round(body.width! * scale);
        const height = Math.round(body.height! * scale);
        return {
          ...el,
          src: body.src!,
          left: Math.round(el.left + (el.width - width) / 2),
          top: Math.round(el.top + (el.height - height) / 2),
          width,
          height,
        };
      });
      useStageStore.getState().updateScene(sceneId, {
        content: { ...slide, canvas: { ...slide.canvas, elements } },
      });
      setFeedback('');
      setOpen(false);
    } catch (err) {
      setError(t('chemFix.error', { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size={compact ? 'icon-sm' : 'icon'}
            aria-label={t('chemFix.button')}
            onClick={() => setOpen(true)}
            data-testid="chem-fix-button"
          >
            <FlaskConical />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{t('chemFix.button')}</TooltipContent>
      </Tooltip>

      <Dialog open={open} onOpenChange={(v) => !busy && setOpen(v)}>
        <DialogContent className="w-[min(94vw,760px)] max-w-3xl">
          <DialogHeader>
            <DialogTitle>{t('chemFix.title')}</DialogTitle>
            <DialogDescription>{t('chemFix.description')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2 max-h-[40vh] overflow-y-auto">
            {drawings.map((d) => (
              <button
                key={d.elementId}
                type="button"
                onClick={() => setSelected(d.elementId)}
                className={cn(
                  'rounded-lg border bg-white p-2 transition-colors',
                  selected === d.elementId
                    ? 'border-violet-500 ring-2 ring-violet-500/30'
                    : 'hover:border-violet-300',
                )}
              >
                <img src={d.preview} alt="" className="mx-auto max-h-36 w-auto" />
              </button>
            ))}
          </div>
          <Textarea
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder={t('chemFix.placeholder')}
            rows={4}
            disabled={busy}
          />
          {error && <p className="text-xs text-red-600">{error}</p>}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              {t('chemFix.cancel')}
            </Button>
            <Button onClick={submit} disabled={busy || !selected || !feedback.trim()}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {busy ? t('chemFix.working') : t('chemFix.submit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
