/**
 * SMILES → 2D molecule graph, using RDKit's WebAssembly build for parsing,
 * sanitizing, kekulizing and 2D coordinate generation. RDKit is loaded lazily
 * (and only once) so modules that never draw chemistry pay nothing for it.
 */
import type { ChemAtom, ChemBond, ChemGraph } from './types.js';

interface RDKitMol {
  is_valid(): boolean;
  set_new_coords(useCoordGen?: boolean): boolean;
  get_molblock(details?: string): string;
  get_json(): string;
  delete(): void;
}

interface RDKitModule {
  get_mol(input: string, details?: string): RDKitMol | null;
}

let rdkitPromise: Promise<RDKitModule> | null = null;

export function loadRDKit(): Promise<RDKitModule> {
  if (!rdkitPromise) {
    rdkitPromise = (async () => {
      // Resolve and load RDKit through Node at runtime, out of the bundler's
      // sight: Next/Turbopack would otherwise try to bundle its WebAssembly.
      const nodeModule = process.getBuiltinModule('node:module') as typeof import('node:module');
      const nodePath = process.getBuiltinModule('node:path') as typeof import('node:path');
      const pkg = ['@rdkit', 'rdkit'].join('/');
      const bases = [import.meta.url, nodePath.join(process.cwd(), 'package.json')];
      let lastError: unknown;
      for (const base of bases) {
        try {
          const req = nodeModule.createRequire(base);
          const wasmPath = req.resolve(`${pkg}/RDKit_minimal.wasm`);
          const init = req(pkg) as (options: { locateFile: () => string }) => Promise<RDKitModule>;
          return await init({ locateFile: () => wasmPath });
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError;
    })();
    rdkitPromise.catch(() => {
      rdkitPromise = null;
    });
  }
  return rdkitPromise;
}

export class ChemParseError extends Error {}

/** Parse one connected (or dot-separated) SMILES into a drawable graph. */
export async function smilesToGraph(smiles: string): Promise<ChemGraph> {
  const rdkit = await loadRDKit();
  const trimmed = smiles.trim();
  if (!trimmed) throw new ChemParseError('Empty SMILES');
  // Keep explicit [H] atoms: mechanisms need them (E2 β-hydrogens, proton transfers).
  const mol = rdkit.get_mol(trimmed, JSON.stringify({ removeHs: false }));
  if (!mol || !mol.is_valid()) {
    mol?.delete();
    throw new ChemParseError(`Invalid SMILES: ${trimmed}`);
  }
  try {
    mol.set_new_coords(true);
    const molblock = mol.get_molblock(JSON.stringify({ kekulize: true }));
    const json = JSON.parse(mol.get_json()) as {
      molecules?: Array<{ atoms?: Array<{ impHs?: number }> }>;
      defaults?: { atom?: { impHs?: number } };
    };
    const defaultH = json.defaults?.atom?.impHs ?? 0;
    const hCounts = (json.molecules?.[0]?.atoms ?? []).map((a) => a.impHs ?? defaultH);
    return parseMolblock(molblock, hCounts);
  } finally {
    mol.delete();
  }
}

/** Parse a V2000 molblock (as written by RDKit). */
export function parseMolblock(molblock: string, hCounts: number[] = []): ChemGraph {
  const lines = molblock.split(/\r?\n/);
  const countsIndex = lines.findIndex((l) => /V2000\s*$/.test(l));
  if (countsIndex < 0) throw new ChemParseError('Molblock is not V2000');
  const counts = lines[countsIndex];
  const nAtoms = parseInt(counts.slice(0, 3), 10);
  const nBonds = parseInt(counts.slice(3, 6), 10);
  const atoms: ChemAtom[] = [];
  for (let i = 0; i < nAtoms; i++) {
    const line = lines[countsIndex + 1 + i];
    const fields = line.trim().split(/\s+/);
    // x y z symbol massDiff charge stereo hCount stereoCare valence H0 - - mapNumber ...
    atoms.push({
      x: parseFloat(fields[0]),
      y: parseFloat(fields[1]),
      symbol: fields[3],
      charge: 0,
      radical: 0,
      hCount: hCounts[i] ?? 0,
      map: parseInt(fields[13] ?? '0', 10) || 0,
    });
  }
  const bonds: ChemBond[] = [];
  for (let i = 0; i < nBonds; i++) {
    const line = lines[countsIndex + 1 + nAtoms + i];
    const a = parseInt(line.slice(0, 3), 10) - 1;
    const b = parseInt(line.slice(3, 6), 10) - 1;
    const order = parseInt(line.slice(6, 9), 10);
    const stereo = parseInt(line.slice(9, 12), 10) || 0;
    bonds.push({ a, b, order: order >= 1 && order <= 3 ? order : 1, stereo });
  }
  for (const line of lines.slice(countsIndex + 1 + nAtoms + nBonds)) {
    const prop = line.match(/^M {2}(CHG|RAD)\s+(\d+)(.*)$/);
    if (!prop) continue;
    const values = prop[3]
      .trim()
      .split(/\s+/)
      .map((v) => parseInt(v, 10));
    for (let k = 0; k + 1 < values.length; k += 2) {
      const atom = atoms[values[k] - 1];
      if (!atom) continue;
      if (prop[1] === 'CHG') atom.charge = values[k + 1];
      else atom.radical = values[k + 1];
    }
  }
  return { atoms, bonds };
}
