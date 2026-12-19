/**
 * Skeletal-formula SVG renderer with electron-pushing arrows.
 *
 * Conventions follow the ACS 1996 drawing settings that most textbooks and
 * ChemDraw use: carbons are line vertices, heteroatoms carry their own label
 * with attached hydrogens ("OH", "H2N"), formal charges are circled, double
 * bonds in rings are drawn on the inside, lone pairs are pairs of dots and
 * curved arrows run from an electron source (lone pair or bond) to a sink
 * (atom or bond). Full heads move two electrons, fishhooks move one.
 */
import type {
  ArrowEnd,
  ChemDrawOptions,
  ChemGraph,
  ChemSvg,
  MechanismArrow,
  ReactionArrowKind,
} from './types.js';

interface Pt {
  x: number;
  y: number;
}

const DEFAULTS: Required<ChemDrawOptions> = {
  bondLength: 30,
  color: '#111111',
  arrowColor: '#c62828',
  fontFamily: 'Arial, Helvetica, sans-serif',
};

const VALENCE_ELECTRONS: Record<string, number> = {
  H: 1,
  Li: 1,
  Na: 1,
  K: 1,
  Mg: 2,
  B: 3,
  Al: 3,
  C: 4,
  Si: 4,
  N: 5,
  P: 5,
  O: 6,
  S: 6,
  Se: 6,
  F: 7,
  Cl: 7,
  Br: 7,
  I: 7,
};

const CHAR_WIDTH: Record<string, number> = {
  H: 0.72,
  C: 0.72,
  N: 0.72,
  O: 0.78,
  S: 0.67,
  P: 0.67,
  F: 0.61,
  B: 0.67,
  I: 0.28,
  K: 0.67,
  M: 0.83,
  L: 0.56,
  A: 0.67,
  l: 0.22,
  r: 0.33,
  i: 0.22,
  a: 0.56,
  e: 0.56,
  g: 0.56,
};

function textWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) w += (CHAR_WIDTH[ch] ?? (/\d/.test(ch) ? 0.56 : 0.6)) * size;
  return w;
}

const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
const len = (a: Pt): number => Math.hypot(a.x, a.y);
const unit = (a: Pt): Pt => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l };
};
const perp = (a: Pt): Pt => ({ x: -a.y, y: a.x });
const fromAngle = (t: number): Pt => ({ x: Math.cos(t), y: Math.sin(t) });
const angleOf = (a: Pt): number => Math.atan2(a.y, a.x);
function angDist(a: number, b: number): number {
  let d = Math.abs(a - b) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d;
}
const f1 = (n: number): string => (Math.round(n * 100) / 100).toString();
/** Escape text and set digits after element symbols as subscripts (H2O, CH3OH). */
function formulaText(text: string, size: number): string {
  const shift = 0.28 * size;
  let cur = 0;
  let out = '';
  for (const part of text.split(/((?<=[A-Za-z)\]])\d+)/)) {
    if (!part) continue;
    const isSub = /^\d+$/.test(part) && out.length > 0;
    const target = isSub ? shift : 0;
    const dy = target - cur;
    const attrs = `${dy ? ` dy="${f1(dy)}"` : ''}${isSub ? ` font-size="${f1(size * 0.7)}"` : ''}`;
    out += attrs ? `<tspan${attrs}>${esc(part)}</tspan>` : esc(part);
    cur = target;
  }
  return out;
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Bounding box tracker for the final viewBox. */
class Bounds {
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  add(p: Pt, pad = 0): void {
    this.minX = Math.min(this.minX, p.x - pad);
    this.minY = Math.min(this.minY, p.y - pad);
    this.maxX = Math.max(this.maxX, p.x + pad);
    this.maxY = Math.max(this.maxY, p.y + pad);
  }
  get empty(): boolean {
    return this.minX === Infinity;
  }
}

// ---------------------------------------------------------------------------
// Placed molecules
// ---------------------------------------------------------------------------

interface LabelBox {
  /** Offsets of the label rectangle relative to the atom centre. */
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface AtomView {
  labeled: boolean;
  box: LabelBox;
  hSide: 'left' | 'right';
  lonePairs: number;
  showLonePairs: boolean;
  /** Directions (radians) chosen for lone pairs, charge, partial charge. */
  lpAngles: number[];
  chargeAngle: number | null;
  partialAngle: number | null;
  partial: '+' | '-' | null;
  /** Direction the lone pair that starts an arrow should face. */
  preferAngle: number | null;
}

export interface PlacedMolecule {
  graph: ChemGraph;
  pos: Pt[];
  neighbors: number[][];
  views: AtomView[];
}

/** Toolkit coordinates → px (y flipped), centred at the origin. */
export function basePositions(graph: ChemGraph, bondLength: number): Pt[] {
  const pts = graph.atoms.map((a) => ({ x: a.x * bondLength, y: -a.y * bondLength }));
  if (pts.length === 0) return pts;
  const cx = (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2;
  const cy = (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2;
  return pts.map((p) => ({ x: p.x - cx, y: p.y - cy }));
}

export function transformPositions(pts: Pt[], rotation: number, flip: boolean, offset: Pt): Pt[] {
  const c = Math.cos(rotation);
  const s = Math.sin(rotation);
  return pts.map((p) => {
    const x = flip ? -p.x : p.x;
    return { x: x * c - p.y * s + offset.x, y: x * s + p.y * c + offset.y };
  });
}

function neighborsOf(graph: ChemGraph): number[][] {
  const n: number[][] = graph.atoms.map(() => []);
  for (const b of graph.bonds) {
    n[b.a].push(b.b);
    n[b.b].push(b.a);
  }
  return n;
}

function bondOrderSum(graph: ChemGraph, i: number): number {
  let s = 0;
  for (const b of graph.bonds) if (b.a === i || b.b === i) s += b.order;
  return s;
}

function lonePairCount(graph: ChemGraph, i: number): number {
  const atom = graph.atoms[i];
  const ve = VALENCE_ELECTRONS[atom.symbol];
  if (ve === undefined || ve < 4) return 0;
  const free = ve - atom.charge - bondOrderSum(graph, i) - atom.hCount - atom.radical;
  return Math.max(0, Math.min(4, Math.floor(free / 2)));
}

export interface MoleculeViewOptions {
  showLonePairs: boolean;
  /** Atom index → direction (radians) its arrow leaves towards. */
  arrowTargets: Map<number, number>;
  partials: Map<number, '+' | '-'>;
  fontSize: number;
  bondLength: number;
}

export function placeMolecule(
  graph: ChemGraph,
  pos: Pt[],
  opts: MoleculeViewOptions,
): PlacedMolecule {
  const neighbors = neighborsOf(graph);
  const carbonCount = graph.atoms.filter((a) => a.symbol === 'C').length;
  const fs = opts.fontSize;
  const views: AtomView[] = graph.atoms.map((atom, i) => {
    const deg = neighbors[i].length;
    const labeled =
      atom.symbol !== 'C' ||
      deg === 0 ||
      (carbonCount === 1 && deg <= 1) ||
      (deg === 1 && graph.atoms[neighbors[i][0]].symbol === 'H');
    // Hydrogens go on the side away from the bonds (or away from the arrow).
    let hSide: 'left' | 'right' = 'right';
    if (deg > 0) {
      const mean = neighbors[i].reduce((s, j) => s + (pos[j].x - pos[i].x), 0);
      hSide = mean > 0.01 ? 'left' : 'right';
    } else if (opts.arrowTargets.has(i)) {
      hSide = Math.cos(opts.arrowTargets.get(i)!) > 0 ? 'left' : 'right';
    }
    const symW = textWidth(atom.symbol, fs);
    const box: LabelBox = labeled
      ? { left: -symW / 2 - 1.5, right: symW / 2 + 1.5, top: -0.42 * fs, bottom: 0.42 * fs }
      : { left: -1, right: 1, top: -1, bottom: 1 };
    const hText = atom.hCount > 0 && labeled ? 'H' : '';
    if (hText) {
      const hW = textWidth('H', fs) + (atom.hCount > 1 ? 0.5 * fs : 0);
      if (hSide === 'right') box.right += hW;
      else box.left -= hW;
      if (atom.hCount > 1) box.bottom += 0.25 * fs;
    }
    const isSource = opts.arrowTargets.has(i);
    const lp = lonePairCount(graph, i);
    const heteroForLp = atom.symbol !== 'C' && atom.symbol !== 'H';
    return {
      labeled,
      box,
      hSide,
      lonePairs: lp,
      showLonePairs: lp > 0 && (isSource || (opts.showLonePairs && heteroForLp)),
      lpAngles: [],
      chargeAngle: null,
      partialAngle: null,
      partial: opts.partials.get(i) ?? null,
      preferAngle: isSource ? opts.arrowTargets.get(i)! : null,
    };
  });

  // Decorations: charge first, then lone pairs, then δ labels.
  views.forEach((view, i) => {
    const occupied = neighbors[i].map((j) => angleOf(sub(pos[j], pos[i])));
    if (view.labeled && graph.atoms[i].hCount > 0)
      occupied.push(view.hSide === 'right' ? 0 : Math.PI);
    const pick = (
      prefer: number | null,
      preferWeight: number,
      kind: 'charge' | 'lp' | 'partial',
    ): number => {
      // Labelled atoms take decorations on the 8 compass points: lone pairs
      // above/below/beside the letter, charges on a corner.
      const step = view.labeled ? Math.PI / 4 : Math.PI / 12;
      let best = -Math.PI / 4;
      let bestScore = -Infinity;
      for (let t = -Math.PI; t < Math.PI - 1e-9; t += step) {
        const diagonal = Math.abs(Math.abs(Math.sin(t)) - Math.abs(Math.cos(t))) < 0.01;
        if (view.labeled && kind === 'charge' && !diagonal) continue;
        const minD = occupied.length ? Math.min(...occupied.map((o) => angDist(o, t))) : Math.PI;
        let score = Math.min(minD, Math.PI / 2);
        if (prefer !== null) score -= preferWeight * angDist(prefer, t);
        else if (kind === 'charge') score -= 0.02 * angDist(-Math.PI / 4, t);
        if (view.labeled && kind === 'lp' && !diagonal) score += 0.15;
        if (score > bestScore) {
          bestScore = score;
          best = t;
        }
      }
      occupied.push(best);
      return best;
    };
    // The lone pair that starts an arrow is placed first, facing its target.
    const leadingPair = view.showLonePairs && view.preferAngle !== null;
    if (leadingPair) view.lpAngles.push(pick(view.preferAngle, 0.6, 'lp'));
    if (graph.atoms[i].charge !== 0) view.chargeAngle = pick(null, 0, 'charge');
    if (view.showLonePairs) {
      for (let k = leadingPair ? 1 : 0; k < view.lonePairs; k++) {
        view.lpAngles.push(pick(null, 0, 'lp'));
      }
    }
    if (view.partial) view.partialAngle = pick(null, 0, 'partial');
  });

  return { graph, pos, neighbors, views };
}

/** Distance from the atom centre to the edge of its label box along `dir`. */
function exitDistance(box: LabelBox, dir: Pt): number {
  const tx = dir.x > 1e-6 ? box.right / dir.x : dir.x < -1e-6 ? box.left / dir.x : Infinity;
  const ty = dir.y > 1e-6 ? box.bottom / dir.y : dir.y < -1e-6 ? box.top / dir.y : Infinity;
  return Math.max(0, Math.min(tx, ty));
}

function ringCenter(mol: PlacedMolecule, bondIndex: number): Pt | null {
  const { graph, neighbors, pos } = mol;
  const bond = graph.bonds[bondIndex];
  // Shortest path a → b avoiding the bond itself.
  const prev = new Map<number, number>([[bond.a, -1]]);
  const queue = [bond.a];
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === bond.b) break;
    for (const nb of neighbors[cur]) {
      if (cur === bond.a && nb === bond.b) continue;
      if (prev.has(nb)) continue;
      prev.set(nb, cur);
      queue.push(nb);
    }
  }
  if (!prev.has(bond.b)) return null;
  const ring: number[] = [];
  for (let c = bond.b; c !== -1; c = prev.get(c)!) ring.push(c);
  if (ring.length > 8) return null;
  const c = ring.reduce((s, i) => add(s, pos[i]), { x: 0, y: 0 });
  return mul(c, 1 / ring.length);
}

// ---------------------------------------------------------------------------
// SVG writer
// ---------------------------------------------------------------------------

class SvgWriter {
  parts: string[] = [];
  bounds = new Bounds();
  constructor(
    readonly o: Required<ChemDrawOptions>,
    readonly fs: number,
  ) {}
  line(p: Pt, q: Pt, width = 1.4, color = this.o.color): void {
    this.parts.push(
      `<line x1="${f1(p.x)}" y1="${f1(p.y)}" x2="${f1(q.x)}" y2="${f1(q.y)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`,
    );
    this.bounds.add(p, 1);
    this.bounds.add(q, 1);
  }
  polygon(pts: Pt[], color = this.o.color): void {
    this.parts.push(
      `<polygon points="${pts.map((p) => `${f1(p.x)},${f1(p.y)}`).join(' ')}" fill="${color}" stroke="${color}" stroke-width="0.6" stroke-linejoin="round"/>`,
    );
    pts.forEach((p) => this.bounds.add(p, 1));
  }
  circle(c: Pt, r: number, fill: string, stroke?: string, width = 1): void {
    this.parts.push(
      `<circle cx="${f1(c.x)}" cy="${f1(c.y)}" r="${f1(r)}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="${width}"` : ''}/>`,
    );
    this.bounds.add(c, r + 1);
  }
  text(
    p: Pt,
    content: string,
    size: number,
    anchor: 'start' | 'middle' | 'end' = 'middle',
    extra = '',
    color = this.o.color,
  ): void {
    this.parts.push(
      `<text x="${f1(p.x)}" y="${f1(p.y + 0.36 * size)}" font-size="${f1(size)}" text-anchor="${anchor}" fill="${color}"${extra}>${content}</text>`,
    );
    const w = textWidth(content.replace(/<[^>]+>/g, ''), size);
    const x0 = anchor === 'start' ? p.x : anchor === 'end' ? p.x - w : p.x - w / 2;
    this.bounds.add({ x: x0, y: p.y - 0.55 * size });
    this.bounds.add({ x: x0 + w, y: p.y + 0.6 * size });
  }
  path(d: string, pts: Pt[], color: string, width: number): void {
    this.parts.push(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round"/>`,
    );
    pts.forEach((p) => this.bounds.add(p, 1));
  }
}

function drawMolecule(w: SvgWriter, mol: PlacedMolecule): void {
  const { graph, pos, views } = mol;
  const BL = w.o.bondLength;
  const fs = w.fs;
  const trimAt = (i: number, toward: Pt): Pt => {
    const v = views[i];
    if (!v.labeled) return pos[i];
    const dir = unit(sub(toward, pos[i]));
    return add(pos[i], mul(dir, exitDistance(v.box, dir) + 1.5));
  };

  graph.bonds.forEach((bond, bi) => {
    const pa = pos[bond.a];
    const pb = pos[bond.b];
    const p = trimAt(bond.a, pb);
    const q = trimAt(bond.b, pa);
    const dir = unit(sub(pb, pa));
    const n = perp(dir);
    const gap = 0.18 * BL;
    if (bond.order === 1) {
      if (bond.stereo === 1) {
        const half = 0.11 * BL;
        w.polygon([p, add(q, mul(n, half)), add(q, mul(n, -half))]);
      } else if (bond.stereo === 6) {
        const steps = 7;
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const c = add(p, mul(sub(q, p), t));
          const half = 0.5 + t * 0.11 * BL;
          w.line(add(c, mul(n, half)), add(c, mul(n, -half)), 1.1);
        }
      } else {
        w.line(p, q);
      }
      return;
    }
    if (bond.order === 3) {
      w.line(p, q);
      w.line(add(p, mul(n, gap)), add(q, mul(n, gap)));
      w.line(add(p, mul(n, -gap)), add(q, mul(n, -gap)));
      return;
    }
    // Double bond: inside the ring, offset towards substituents, or centred.
    const center = ringCenter(mol, bi);
    let side = 0;
    if (center) {
      side = Math.sign((center.x - pa.x) * n.x + (center.y - pa.y) * n.y) || 1;
    } else {
      const aLabeledTerminal = views[bond.a].labeled && mol.neighbors[bond.a].length === 1;
      const bLabeledTerminal = views[bond.b].labeled && mol.neighbors[bond.b].length === 1;
      if (!aLabeledTerminal && !bLabeledTerminal) {
        let s = 0;
        for (const [atom, other] of [
          [bond.a, bond.b],
          [bond.b, bond.a],
        ]) {
          for (const nb of mol.neighbors[atom]) {
            if (nb === other) continue;
            const v = sub(pos[nb], pos[atom]);
            s += v.x * n.x + v.y * n.y;
          }
        }
        side = Math.sign(s);
      }
    }
    if (side === 0) {
      w.line(add(p, mul(n, gap / 2)), add(q, mul(n, gap / 2)));
      w.line(add(p, mul(n, -gap / 2)), add(q, mul(n, -gap / 2)));
    } else {
      w.line(p, q);
      const shrinkA = views[bond.a].labeled ? 0 : 0.14 * BL;
      const shrinkB = views[bond.b].labeled ? 0 : 0.14 * BL;
      const off = mul(n, side * gap);
      w.line(add(add(p, mul(dir, shrinkA)), off), add(add(q, mul(dir, -shrinkB)), off));
    }
  });

  graph.atoms.forEach((atom, i) => {
    const v = views[i];
    const c = pos[i];
    if (v.labeled) {
      w.text(c, esc(atom.symbol), fs);
      if (atom.hCount > 0) {
        const symW = textWidth(atom.symbol, fs);
        const sub2 =
          atom.hCount > 1
            ? `<tspan font-size="${f1(fs * 0.7)}" dy="${f1(fs * 0.28)}">${atom.hCount}</tspan>`
            : '';
        if (v.hSide === 'right') {
          w.text({ x: c.x + symW / 2, y: c.y }, `H${sub2}`, fs, 'start');
        } else {
          const hW = atom.hCount > 1 ? 0.5 * fs : 0;
          w.text({ x: c.x - symW / 2 - hW, y: c.y }, 'H', fs, 'end');
          if (atom.hCount > 1) {
            w.text(
              { x: c.x - symW / 2 - hW + 0.05 * fs, y: c.y + 0.28 * fs },
              String(atom.hCount),
              fs * 0.7,
              'start',
            );
          }
        }
      }
    }
    if (atom.charge !== 0 && v.chargeAngle !== null) {
      const dir = fromAngle(v.chargeAngle);
      const r = 0.25 * fs;
      const dist = v.labeled ? exitDistance(v.box, dir) + r + 2 : 0.32 * BL;
      const cc = add(c, mul(dir, dist));
      w.circle(cc, r, 'none', w.o.color, 0.9);
      w.line({ x: cc.x - r * 0.55, y: cc.y }, { x: cc.x + r * 0.55, y: cc.y }, 1);
      if (atom.charge > 0)
        w.line({ x: cc.x, y: cc.y - r * 0.55 }, { x: cc.x, y: cc.y + r * 0.55 }, 1);
      const mag = Math.abs(atom.charge);
      if (mag > 1) w.text(add(cc, { x: -r - 1, y: 0 }), String(mag), fs * 0.6, 'end');
    }
    for (const t of v.lpAngles) {
      const dir = fromAngle(t);
      const base = add(c, mul(dir, lonePairDistance(v, dir)));
      const nrm = perp(dir);
      w.circle(add(base, mul(nrm, 2.3)), 1.5, w.o.color);
      w.circle(add(base, mul(nrm, -2.3)), 1.5, w.o.color);
    }
    if (atom.radical > 0 && !v.lpAngles.length) {
      const dir = fromAngle(-Math.PI / 2);
      w.circle(add(c, mul(dir, v.labeled ? exitDistance(v.box, dir) + 3 : 6)), 1.6, w.o.color);
    }
    if (v.partial && v.partialAngle !== null) {
      const dir = fromAngle(v.partialAngle);
      const dist = (v.labeled ? exitDistance(v.box, dir) : 0) + 0.42 * fs;
      w.text(
        add(c, mul(dir, dist)),
        `δ${v.partial === '+' ? '+' : '−'}`,
        fs * 0.7,
        'middle',
        ' font-style="italic"',
      );
    }
  });
}

function lonePairDistance(v: AtomView, dir: Pt): number {
  return v.labeled ? exitDistance(v.box, dir) + 4 : 7;
}

// ---------------------------------------------------------------------------
// Curved arrows
// ---------------------------------------------------------------------------

export interface AtomRef {
  mol: number;
  atom: number;
}

export interface ResolvedArrow {
  from: { kind: 'atom'; ref: AtomRef } | { kind: 'bond'; a: AtomRef; b: AtomRef };
  to: { kind: 'atom'; ref: AtomRef } | { kind: 'bond'; a: AtomRef; b: AtomRef };
  electrons: 'pair' | 'single';
}

function endCenter(
  mols: PlacedMolecule[],
  e: { kind: 'atom'; ref: AtomRef } | { kind: 'bond'; a: AtomRef; b: AtomRef },
): Pt {
  if (e.kind === 'atom') return mols[e.ref.mol].pos[e.ref.atom];
  return mul(add(mols[e.a.mol].pos[e.a.atom], mols[e.b.mol].pos[e.b.atom]), 0.5);
}

function clutterNear(mols: PlacedMolecule[], p: Pt, bl: number): number {
  let s = 0;
  for (const m of mols) {
    for (const q of m.pos) {
      const d = len(sub(p, q));
      if (d < bl * 1.2) s += (bl * 1.2 - d) / bl;
    }
  }
  return s;
}

function atomPos(mols: PlacedMolecule[], r: AtomRef): Pt {
  return mols[r.mol].pos[r.atom];
}

function drawCurvedArrow(w: SvgWriter, mols: PlacedMolecule[], arrow: ResolvedArrow): void {
  const bl = w.o.bondLength;
  const color = w.o.arrowColor;
  const fromC = endCenter(mols, arrow.from);
  const toC = endCenter(mols, arrow.to);
  // Bulge side: the side of the centre-to-centre chord with fewer atoms nearby.
  const centreChord = sub(toC, fromC);
  const n = perp(unit(len(centreChord) > 1e-3 ? centreChord : { x: 1, y: 0 }));
  const probe = Math.max(0.6 * bl, 0.3 * len(centreChord));
  const midC = add(fromC, mul(centreChord, 0.5));
  const sideA = clutterNear(mols, add(midC, mul(n, probe)), bl);
  const sideB = clutterNear(mols, add(midC, mul(n, -probe)), bl);
  let side = sideA <= sideB ? 1 : -1;
  if (Math.abs(sideA - sideB) < 0.05) side = n.y < 0 ? 1 : -1; // prefer arching upwards
  const sideDir = mul(n, side);

  const bondNormalTowardSide = (a: AtomRef, b: AtomRef): Pt => {
    const bn = perp(unit(sub(atomPos(mols, b), atomPos(mols, a))));
    return bn.x * sideDir.x + bn.y * sideDir.y >= 0 ? bn : mul(bn, -1);
  };

  // Start: a lone pair (atom) or the middle of a bond, on the bulge side.
  let p0: Pt;
  if (arrow.from.kind === 'atom') {
    const mol = mols[arrow.from.ref.mol];
    const v = mol.views[arrow.from.ref.atom];
    const c = mol.pos[arrow.from.ref.atom];
    const toward = angleOf(sub(toC, c));
    if (v.lpAngles.length) {
      const t = v.lpAngles.reduce((best, a) =>
        angDist(a, toward) < angDist(best, toward) ? a : best,
      );
      const dir = fromAngle(t);
      p0 = add(c, mul(dir, lonePairDistance(v, dir) + 3.5));
    } else {
      const dir = fromAngle(toward);
      p0 = add(c, mul(dir, (v.labeled ? exitDistance(v.box, dir) : 2) + 3));
    }
  } else {
    p0 = add(fromC, mul(bondNormalTowardSide(arrow.from.a, arrow.from.b), 4));
  }

  // End: an atom, approached from the bulge side, or the middle of a bond.
  let p3: Pt;
  if (arrow.to.kind === 'atom') {
    const mol = mols[arrow.to.ref.mol];
    const v = mol.views[arrow.to.ref.atom];
    const c = mol.pos[arrow.to.ref.atom];
    const back = unit(sub(fromC, c));
    const dir = unit(add(mul(sideDir, 0.8), mul(back, 0.6)));
    p3 = add(c, mul(dir, (v.labeled ? exitDistance(v.box, dir) : 3) + 3));
  } else {
    p3 = add(toC, mul(bondNormalTowardSide(arrow.to.a, arrow.to.b), 4));
  }

  const chord = sub(p3, p0);
  const span = Math.max(len(chord), 1);
  const bulge = Math.max(0.6 * bl, 0.35 * span);
  const off = mul(sideDir, bulge);
  const c1 = add(add(p0, mul(chord, 0.1)), off);
  const c2 = add(add(p0, mul(chord, 0.9)), off);
  // Shorten the curve so the head tip lands on p3.
  const headLen = 7.5;
  const tangent = unit(sub(p3, c2));
  const tail = add(p3, mul(tangent, -headLen * 0.8));
  w.path(
    `M ${f1(p0.x)} ${f1(p0.y)} C ${f1(c1.x)} ${f1(c1.y)}, ${f1(c2.x)} ${f1(c2.y)}, ${f1(tail.x)} ${f1(tail.y)}`,
    [p0, add(add(p0, mul(chord, 0.5)), mul(off, 0.75)), p3],
    color,
    1.3,
  );
  const backPt = add(p3, mul(tangent, -headLen));
  const wing = perp(tangent);
  const halfW = 3.4;
  if (arrow.electrons === 'single') {
    // Fishhook: a single barb on the outer side of the curve.
    const outer = Math.sign(wing.x * sideDir.x + wing.y * sideDir.y) || 1;
    w.polygon(
      [p3, add(backPt, mul(wing, outer * halfW)), add(p3, mul(tangent, -headLen * 0.75))],
      color,
    );
  } else {
    w.polygon(
      [
        p3,
        add(backPt, mul(wing, halfW)),
        add(p3, mul(tangent, -headLen * 0.7)),
        add(backPt, mul(wing, -halfW)),
      ],
      color,
    );
  }
}

// ---------------------------------------------------------------------------
// Reaction arrows
// ---------------------------------------------------------------------------

function drawReactionArrow(
  w: SvgWriter,
  x0: number,
  x1: number,
  kind: ReactionArrowKind,
  above?: string,
  below?: string,
): void {
  const y = 0;
  const color = w.o.color;
  const head = 9;
  const hw = 3.8;
  if (kind === 'equilibrium') {
    const d = 3;
    w.line({ x: x0, y: y - d }, { x: x1, y: y - d }, 1.4);
    w.polygon([
      { x: x1, y: y - d },
      { x: x1 - head, y: y - d - hw },
      { x: x1 - head * 0.75, y: y - d },
    ]);
    w.line({ x: x0, y: y + d }, { x: x1, y: y + d }, 1.4);
    w.polygon([
      { x: x0, y: y + d },
      { x: x0 + head, y: y + d + hw },
      { x: x0 + head * 0.75, y: y + d },
    ]);
  } else if (kind === 'retro') {
    const d = 3;
    w.line({ x: x0, y: y - d }, { x: x1 - 6, y: y - d }, 1.4);
    w.line({ x: x0, y: y + d }, { x: x1 - 6, y: y + d }, 1.4);
    w.path(
      `M ${f1(x1 - 10)} ${f1(y - 8)} L ${f1(x1)} ${f1(y)} L ${f1(x1 - 10)} ${f1(y + 8)}`,
      [
        { x: x1, y: y - 8 },
        { x: x1, y: y + 8 },
      ],
      color,
      1.4,
    );
  } else {
    w.line({ x: x0, y }, { x: x1 - head * 0.6, y }, 1.4);
    w.polygon([
      { x: x1, y },
      { x: x1 - head, y: y - hw },
      { x: x1 - head * 0.7, y },
      { x: x1 - head, y: y + hw },
    ]);
    if (kind === 'resonance') {
      w.polygon([
        { x: x0, y },
        { x: x0 + head, y: y - hw },
        { x: x0 + head * 0.7, y },
        { x: x0 + head, y: y + hw },
      ]);
    }
  }
  const cx = (x0 + x1) / 2;
  const small = w.fs * 0.75;
  if (above) w.text({ x: cx, y: y - 0.95 * small - 2 }, formulaText(above, small), small);
  if (below) w.text({ x: cx, y: y + 0.95 * small + 2 }, formulaText(below, small), small);
}

// ---------------------------------------------------------------------------
// Scheme assembly
// ---------------------------------------------------------------------------

export interface SchemeFragment {
  graph: ChemGraph;
}

export interface SchemeInput {
  stages: SchemeFragment[][];
  conditions?: string[];
  conditionsBelow?: string[];
  arrowKinds?: ReactionArrowKind[];
  arrows?: MechanismArrow[];
  showLonePairs?: boolean;
  partialCharges?: Array<[number, '+' | '-']>;
}

interface Located {
  frag: number;
  atom: number;
}

function findMap(frags: SchemeFragment[], map: number): Located | null {
  for (let f = 0; f < frags.length; f++) {
    const i = frags[f].graph.atoms.findIndex((a) => a.map === map);
    if (i >= 0) return { frag: f, atom: i };
  }
  return null;
}

type EndRef = { kind: 'atom'; at: Located } | { kind: 'bond'; a: Located; b: Located };

function resolveEnd(frags: SchemeFragment[], end: ArrowEnd): EndRef | null {
  if (typeof end === 'number') {
    const at = findMap(frags, end);
    return at ? { kind: 'atom', at } : null;
  }
  if (Array.isArray(end) && end.length === 2) {
    const a = findMap(frags, end[0]);
    const b = findMap(frags, end[1]);
    return a && b ? { kind: 'bond', a, b } : null;
  }
  return null;
}

const FRAGMENT_GAP_FACTOR = 0.9;

interface Orientation {
  rotation: number;
  flip: boolean;
}

/** Horizontal room each atom needs around its centre (label, H, charge, lone pairs). */
function labelExtents(graph: ChemGraph, fs: number): number[] {
  const neighbors = neighborsOf(graph);
  const carbons = graph.atoms.filter((a) => a.symbol === 'C').length;
  return graph.atoms.map((a, i) => {
    const deg = neighbors[i].length;
    const labeled = a.symbol !== 'C' || deg === 0 || (carbons === 1 && deg <= 1);
    let e = labeled ? textWidth(a.symbol, fs) / 2 + 3 : 4;
    if (labeled && a.hCount > 0) e += textWidth('H', fs) + (a.hCount > 1 ? 0.5 * fs : 0);
    if (a.charge !== 0) e += 0.55 * fs;
    if (labeled && a.symbol !== 'C' && a.symbol !== 'H') e += 6;
    return e;
  });
}

/** Lay fragments out left → right on the baseline y = 0. */
function layoutStage(
  bases: Pt[][],
  extents: number[][],
  orientations: Orientation[],
  startX: number,
  gap: number,
): { positions: Pt[][]; plusX: number[]; endX: number } {
  const positions: Pt[][] = [];
  const plusX: number[] = [];
  let x = startX;
  bases.forEach((base, f) => {
    const o = orientations[f];
    const rotated = transformPositions(base, o.rotation, o.flip, { x: 0, y: 0 });
    const ext = extents[f];
    const minX = rotated.length ? Math.min(...rotated.map((p, i) => p.x - ext[i])) : 0;
    const maxX = rotated.length ? Math.max(...rotated.map((p, i) => p.x + ext[i])) : 0;
    const ys = rotated.map((p) => p.y);
    const cy = ys.length ? (Math.min(...ys) + Math.max(...ys)) / 2 : 0;
    if (f > 0) {
      plusX.push(x + gap / 2);
      x += gap;
    }
    positions.push(rotated.map((p) => ({ x: p.x - minX + x, y: p.y - cy })));
    x += maxX - minX;
  });
  return { positions, plusX, endX: x };
}

function endPosition(positions: Pt[][], e: EndRef): Pt {
  if (e.kind === 'atom') return positions[e.at.frag][e.at.atom];
  return mul(add(positions[e.a.frag][e.a.atom], positions[e.b.frag][e.b.atom]), 0.5);
}

function chooseOrientations(
  bases: Pt[][],
  extents: number[][],
  arrows: Array<{ from: EndRef; to: EndRef }>,
  gap: number,
): Orientation[] {
  const orientations: Orientation[] = bases.map(() => ({ rotation: 0, flip: false }));
  if (!arrows.length) return orientations;
  const fragOf = (e: EndRef): number[] => (e.kind === 'atom' ? [e.at.frag] : [e.a.frag, e.b.frag]);
  const involved = new Set<number>();
  arrows.forEach((a) => {
    const fs = new Set([...fragOf(a.from), ...fragOf(a.to)]);
    if (fs.size > 1) fs.forEach((f) => involved.add(f));
  });
  if (!involved.size) return orientations;
  const score = (ors: Orientation[]): number => {
    const { positions } = layoutStage(bases, extents, ors, 0, gap);
    let s = 0;
    const attackers: Pt[] = [];
    for (const a of arrows) {
      const p = endPosition(positions, a.from);
      const q = endPosition(positions, a.to);
      const cross = new Set([...fragOf(a.from), ...fragOf(a.to)]).size > 1;
      if (cross) {
        s += len(sub(p, q));
        s += 0.5 * Math.abs(p.y - q.y);
        attackers.push(p);
      }
    }
    // Leaving groups (bond → atom inside one fragment) point away from the attack.
    for (const a of arrows) {
      if (a.from.kind === 'bond' && a.to.kind === 'atom' && attackers.length) {
        const q = endPosition(positions, a.to);
        s -= 0.5 * Math.min(...attackers.map((p) => len(sub(p, q))));
      }
    }
    return s;
  };
  for (let pass = 0; pass < 2; pass++) {
    for (const f of involved) {
      let best = orientations[f];
      let bestScore = score(orientations);
      for (const flip of [false, true]) {
        for (let k = 0; k < 24; k++) {
          const cand = { rotation: (k * Math.PI) / 12, flip };
          const trial = orientations.slice();
          trial[f] = cand;
          const sc = score(trial) + 0.01 * (k === 0 && !flip ? -1 : 0);
          if (sc < bestScore - 1e-6) {
            bestScore = sc;
            best = cand;
          }
        }
      }
      orientations[f] = best;
    }
  }
  return orientations;
}

/** Orient later-stage fragments like their mapped atoms in the previous stage. */
function matchOrientation(base: Pt[], graph: ChemGraph, reference: Map<number, Pt>): Orientation {
  const mapped = graph.atoms
    .map((a, i) => ({ map: a.map, i }))
    .filter((m) => m.map > 0 && reference.has(m.map));
  if (mapped.length < 2) return { rotation: 0, flip: false };
  let best: Orientation = { rotation: 0, flip: false };
  let bestScore = -Infinity;
  for (const flip of [false, true]) {
    for (let k = 0; k < 24; k++) {
      const o = { rotation: (k * Math.PI) / 12, flip };
      const pts = transformPositions(base, o.rotation, o.flip, { x: 0, y: 0 });
      let s = 0;
      for (let u = 0; u < mapped.length; u++) {
        for (let v = u + 1; v < mapped.length; v++) {
          const d1 = unit(sub(pts[mapped[v].i], pts[mapped[u].i]));
          const d2 = unit(sub(reference.get(mapped[v].map)!, reference.get(mapped[u].map)!));
          s += d1.x * d2.x + d1.y * d2.y;
        }
      }
      if (k === 0 && !flip) s += 1e-3;
      if (s > bestScore) {
        bestScore = s;
        best = o;
      }
    }
  }
  return best;
}

export function renderScheme(input: SchemeInput, options: ChemDrawOptions = {}): ChemSvg {
  const o = { ...DEFAULTS, ...options };
  const BL = o.bondLength;
  const fs = 0.58 * BL;
  const w = new SvgWriter(o, fs);
  const gap = FRAGMENT_GAP_FACTOR * BL + fs;
  const arrowLen = Math.max(2.2 * BL, 60);

  let x = 0;
  const previousMapPos = new Map<number, Pt>();
  input.stages.forEach((frags, stageIndex) => {
    const bases = frags.map((f) => basePositions(f.graph, BL));
    const extents = frags.map((f) => labelExtents(f.graph, fs));
    const stageArrows = (input.arrows ?? [])
      .filter((a) => (a.stage ?? 0) === stageIndex)
      .map((a) => ({ spec: a, from: resolveEnd(frags, a.from), to: resolveEnd(frags, a.to) }))
      .filter((a): a is { spec: MechanismArrow; from: EndRef; to: EndRef } => !!a.from && !!a.to);
    let orientations: Orientation[];
    if (stageArrows.length) {
      orientations = chooseOrientations(bases, extents, stageArrows, gap);
    } else if (stageIndex > 0) {
      orientations = frags.map((f, i) => matchOrientation(bases[i], f.graph, previousMapPos));
    } else {
      orientations = frags.map(() => ({ rotation: 0, flip: false }));
    }
    const { positions, plusX, endX } = layoutStage(bases, extents, orientations, x, gap);

    // Arrow sources need their lone pairs facing the target.
    const arrowTargets = frags.map(() => new Map<number, number>());
    for (const a of stageArrows) {
      if (a.from.kind === 'atom') {
        const p = positions[a.from.at.frag][a.from.at.atom];
        const q = endPosition(positions, a.to);
        arrowTargets[a.from.at.frag].set(a.from.at.atom, angleOf(sub(q, p)));
      }
    }
    const partials = frags.map(() => new Map<number, '+' | '-'>());
    if (stageIndex === 0) {
      for (const [map, sign] of input.partialCharges ?? []) {
        const at = findMap(frags, map);
        if (at) partials[at.frag].set(at.atom, sign);
      }
    }
    const placed = frags.map((f, i) =>
      placeMolecule(f.graph, positions[i], {
        showLonePairs: !!input.showLonePairs,
        arrowTargets: arrowTargets[i],
        partials: partials[i],
        fontSize: fs,
        bondLength: BL,
      }),
    );
    placed.forEach((m) => drawMolecule(w, m));
    plusX.forEach((px) => w.text({ x: px, y: 0 }, '+', fs * 1.1));
    for (const a of stageArrows) {
      const toRef = (e: EndRef): ResolvedArrow['from'] =>
        e.kind === 'atom'
          ? { kind: 'atom', ref: { mol: e.at.frag, atom: e.at.atom } }
          : {
              kind: 'bond',
              a: { mol: e.a.frag, atom: e.a.atom },
              b: { mol: e.b.frag, atom: e.b.atom },
            };
      drawCurvedArrow(w, placed, {
        from: toRef(a.from),
        to: toRef(a.to),
        electrons: a.spec.electrons === 'single' ? 'single' : 'pair',
      });
    }
    previousMapPos.clear();
    placed.forEach((m) =>
      m.graph.atoms.forEach((atom, i) => {
        if (atom.map > 0) previousMapPos.set(atom.map, m.pos[i]);
      }),
    );
    x = endX;
    if (stageIndex < input.stages.length - 1) {
      const above = input.conditions?.[stageIndex];
      const below = input.conditionsBelow?.[stageIndex];
      const textLen = Math.max(
        above ? textWidth(above, fs * 0.75) : 0,
        below ? textWidth(below, fs * 0.75) : 0,
      );
      const length = Math.max(arrowLen, textLen + 20);
      drawReactionArrow(
        w,
        x + 6,
        x + 6 + length,
        input.arrowKinds?.[stageIndex] ?? 'forward',
        above,
        below,
      );
      x += length + 12;
    }
  });

  const b = w.bounds.empty
    ? Object.assign(new Bounds(), { minX: 0, minY: 0, maxX: 10, maxY: 10 })
    : w.bounds;
  const pad = 6;
  const vx = b.minX - pad;
  const vy = b.minY - pad;
  const width = b.maxX - b.minX + 2 * pad;
  const height = b.maxY - b.minY + 2 * pad;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f1(vx)} ${f1(vy)} ${f1(width)} ${f1(height)}" width="${f1(width)}" height="${f1(height)}" font-family="${esc(o.fontFamily)}">` +
    w.parts.join('') +
    `</svg>`;
  return { svg, width, height };
}

/** Single molecule convenience wrapper. */
export function renderMolecule(
  graph: ChemGraph,
  options: ChemDrawOptions & { showLonePairs?: boolean } = {},
): ChemSvg {
  return renderScheme({ stages: [[{ graph }]], showLonePairs: options.showLonePairs }, options);
}
