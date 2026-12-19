/**
 * Chemistry drawing contracts.
 *
 * A molecule graph comes from a toolkit (RDKit) with 2D coordinates and is
 * drawn by our own SVG renderer, so that structures follow the conventions
 * chemists use on paper (skeletal formulas, heteroatom labels, circled formal
 * charges, lone pairs, curved electron-pushing arrows).
 */

export interface ChemAtom {
  /** Element symbol, e.g. "C", "O", "Br", "H". */
  symbol: string;
  /** Toolkit coordinates (y up, bond length ≈ 1). */
  x: number;
  y: number;
  charge: number;
  /** Implicit hydrogens to print with a heteroatom label. */
  hCount: number;
  /** Atom-map number from the SMILES (`[CH3:2]`), 0 when absent. */
  map: number;
  radical: number;
}

export interface ChemBond {
  a: number;
  b: number;
  /** 1, 2, 3 (aromatic rings are kekulized before drawing). */
  order: number;
  /** 0 none, 1 wedge (narrow end at `a`), 6 hash (narrow end at `a`). */
  stereo: number;
}

export interface ChemGraph {
  atoms: ChemAtom[];
  bonds: ChemBond[];
}

/**
 * One end of a curved arrow, given with atom-map numbers:
 * a number is an atom (its lone pair when it is the start),
 * a pair `[a, b]` is the bond between those atoms.
 */
export type ArrowEnd = number | [number, number];

export interface MechanismArrow {
  from: ArrowEnd;
  to: ArrowEnd;
  /** "pair" = full head (2 electrons, default); "single" = fishhook (1 electron). */
  electrons?: 'pair' | 'single';
  /** Stage the arrow belongs to, default 0 (the reactants). */
  stage?: number;
}

export type ReactionArrowKind = 'forward' | 'equilibrium' | 'resonance' | 'retro';

export interface ChemSchemeSpec {
  /** Each stage is a list of SMILES fragments drawn side by side with "+". */
  stages: string[][];
  /** Text above each reaction arrow (length = stages.length - 1). */
  conditions?: string[];
  /** Text below each reaction arrow. */
  conditionsBelow?: string[];
  /** Kind of each reaction arrow, default "forward". */
  arrowKinds?: ReactionArrowKind[];
  arrows?: MechanismArrow[];
  /** Draw every lone pair on heteroatoms, not only the ones that push electrons. */
  showLonePairs?: boolean;
  /** Draw δ+ / δ− labels: list of [atomMap, "+" | "-"], resolved in stage 0. */
  partialCharges?: Array<[number, '+' | '-']>;
}

export interface ChemDrawOptions {
  bondLength?: number;
  color?: string;
  arrowColor?: string;
  fontFamily?: string;
}

export interface ChemSvg {
  svg: string;
  width: number;
  height: number;
}
