/**
 * The slide model asks for `{"type": "chem", ...}` elements. They are rendered
 * here to skeletal-formula SVG and replaced by ordinary image elements, so the
 * renderer, editor and exporters need no new element type.
 */
import { renderScheme } from './draw.js';
import { smilesToGraph } from './rdkit.js';
import { embedChemSpec } from './spec-embed.js';
import type {
  ChemDrawOptions,
  ChemSchemeSpec,
  ChemSvg,
  MechanismArrow,
  ReactionArrowKind,
} from './types.js';

export const CHEM_ELEMENT_TYPE = 'chem';

export interface ChemElementInput {
  type: 'chem';
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  /** A single molecule. */
  smiles?: string;
  /** A reaction or mechanism. */
  reaction?: {
    reactants?: string[];
    products?: string[];
    /** Intermediates between reactants and products, one stage each. */
    intermediates?: string[][];
    stages?: string[][];
    conditions?: string | string[];
    conditionsBelow?: string | string[];
    arrow?: ReactionArrowKind;
    arrowKinds?: ReactionArrowKind[];
    arrows?: MechanismArrow[];
    partialCharges?: Array<[number, '+' | '-']>;
  };
  showLonePairs?: boolean;
  color?: string;
  arrowColor?: string;
  name?: string;
}

const MAX_STAGES = 6;
const MAX_FRAGMENTS = 6;

function asList(v: string | string[] | undefined, n: number): string[] | undefined {
  if (v === undefined) return undefined;
  const list = Array.isArray(v) ? v : [v];
  return Array.from({ length: n }, (_, i) => list[i] ?? '');
}

export function chemSpecFromElement(el: ChemElementInput): ChemSchemeSpec {
  if (el.reaction) {
    const r = el.reaction;
    const stages =
      r.stages && r.stages.length
        ? r.stages
        : [r.reactants ?? [], ...(r.intermediates ?? []), ...(r.products ? [r.products] : [])];
    const clean = stages
      .map((s) => (Array.isArray(s) ? s : [s]).filter((x) => typeof x === 'string' && x.trim()))
      .filter((s) => s.length)
      .slice(0, MAX_STAGES)
      .map((s) => s.slice(0, MAX_FRAGMENTS));
    const transitions = Math.max(clean.length - 1, 0);
    return {
      stages: clean,
      conditions: asList(r.conditions, transitions),
      conditionsBelow: asList(r.conditionsBelow, transitions),
      arrowKinds: r.arrowKinds ?? (r.arrow ? Array(transitions).fill(r.arrow) : undefined),
      arrows: Array.isArray(r.arrows) ? r.arrows : undefined,
      partialCharges: Array.isArray(r.partialCharges) ? r.partialCharges : undefined,
      showLonePairs: el.showLonePairs,
    };
  }
  return { stages: [[el.smiles ?? '']], showLonePairs: el.showLonePairs };
}

export async function renderChemSpec(
  spec: ChemSchemeSpec,
  options: ChemDrawOptions = {},
): Promise<ChemSvg> {
  const stages = [] as Array<Array<{ graph: Awaited<ReturnType<typeof smilesToGraph>> }>>;
  for (const stage of spec.stages) {
    const frags = [];
    for (const smiles of stage) {
      // Dot-separated input becomes separate fragments with "+" between them.
      for (const part of smiles.split('.').filter((p) => p.trim())) {
        frags.push({ graph: await smilesToGraph(part) });
      }
    }
    stages.push(frags);
  }
  return renderScheme(
    {
      stages,
      conditions: spec.conditions,
      conditionsBelow: spec.conditionsBelow,
      arrowKinds: spec.arrowKinds,
      arrows: spec.arrows,
      showLonePairs: spec.showLonePairs,
      partialCharges: spec.partialCharges,
    },
    options,
  );
}

/** The part of a chem element that describes the drawing (no box, no styling). */
export function storedSpec(
  el: ChemElementInput,
): Pick<ChemElementInput, 'smiles' | 'reaction' | 'showLonePairs'> {
  return {
    ...(el.reaction ? { reaction: el.reaction } : { smiles: el.smiles ?? '' }),
    ...(el.showLonePairs ? { showLonePairs: true } : {}),
  };
}

export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

interface Logger {
  warn(message: string, ...meta: unknown[]): void;
}

/**
 * Replace chem elements with image elements holding the rendered SVG, fitted
 * (contain) inside the box the model chose. Elements that fail are dropped.
 */
export async function processChemElements<T extends { type?: unknown }>(
  elements: T[],
  log?: Logger,
): Promise<T[]> {
  if (!elements.some((el) => el && (el as { type?: unknown }).type === CHEM_ELEMENT_TYPE)) {
    return elements;
  }
  const out: T[] = [];
  for (const el of elements) {
    if (!el || el.type !== CHEM_ELEMENT_TYPE) {
      out.push(el);
      continue;
    }
    const chem = el as unknown as ChemElementInput;
    try {
      const rendered = await renderChemSpec(chemSpecFromElement(chem), {
        color: chem.color,
        arrowColor: chem.arrowColor,
      });
      const boxW = Number(chem.width) > 0 ? Number(chem.width) : rendered.width;
      const boxH = Number(chem.height) > 0 ? Number(chem.height) : rendered.height;
      // Never enlarge past 2× natural size: lines and labels would get too thick.
      const scale = Math.min(boxW / rendered.width, boxH / rendered.height, 2);
      const width = Math.round(rendered.width * scale);
      const height = Math.round(rendered.height * scale);
      const left = (Number(chem.left) || 0) + Math.round((boxW - width) / 2);
      const top = (Number(chem.top) || 0) + Math.round((boxH - height) / 2);
      out.push({
        type: 'image',
        left,
        top,
        width,
        height,
        fixedRatio: true,
        src: svgDataUri(embedChemSpec(rendered.svg, storedSpec(chem))),
        ...(chem.name ? { name: chem.name } : {}),
      } as unknown as T);
    } catch (err) {
      log?.warn(
        `Failed to render chem element: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return out;
}
