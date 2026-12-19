import { describe, expect, it } from 'vitest';
import { processChemElements, renderChemSpec } from '../src/chem/chem-elements.js';
import { parseMolblock } from '../src/chem/rdkit.js';

describe('chem elements', () => {
  it('renders a molecule as a contained SVG image element', async () => {
    const [el] = await processChemElements([
      { type: 'chem', left: 100, top: 100, width: 400, height: 300, smiles: 'c1ccccc1O' },
    ]);
    expect(el).toMatchObject({ type: 'image', fixedRatio: true });
    const img = el as unknown as { src: string; width: number; height: number; left: number };
    expect(img.src.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(img.width).toBeLessThanOrEqual(400);
    expect(img.height).toBeLessThanOrEqual(300);
    const svg = Buffer.from(img.src.split(',')[1], 'base64').toString('utf8');
    // Phenol: the O is labelled with its H, carbons are bare vertices.
    expect(svg).toContain('>O</text>');
    expect(svg).not.toContain('>C</text>');
  });

  it('draws curved arrows, lone pairs and circled charges for an SN2 mechanism', async () => {
    const { svg } = await renderChemSpec({
      stages: [
        ['[OH-:1]', '[CH3:2][Br:3]'],
        ['[OH:1][CH3:2]', '[Br-:3]'],
      ],
      conditions: ['H2O'],
      arrows: [
        { from: 1, to: 2 },
        { from: [2, 3], to: 3 },
      ],
    });
    // Two curved arrows (cubic Bézier paths in the arrow colour).
    expect(svg.match(/<path d="M [^"]+ C /g)?.length).toBe(2);
    // Hydroxide shows its three lone pairs (six dots).
    expect(svg.match(/r="1.5"/g)?.length).toBeGreaterThanOrEqual(6);
    // Circled charges on HO⁻ and Br⁻.
    expect(svg.match(/<circle[^>]*fill="none"/g)?.length).toBe(2);
    expect(svg).toContain('>2</tspan>');
  });

  it('drops a chem element with invalid SMILES instead of failing the slide', async () => {
    const warnings: string[] = [];
    const out = await processChemElements(
      [
        { type: 'text', left: 0, top: 0, width: 10, height: 10 },
        { type: 'chem', smiles: 'C1CC(' },
      ],
      { warn: (m: string) => void warnings.push(m) },
    );
    expect(out).toHaveLength(1);
    expect(warnings[0]).toContain('Invalid SMILES');
  });

  it('reads charges and atom maps from a molblock', () => {
    const g = parseMolblock(
      [
        '',
        '     RDKit          2D',
        '',
        '  1  0  0  0  0  0  0  0  0  0999 V2000',
        '    0.0000    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  1  0  0',
        'M  CHG  1   1  -1',
        'M  END',
      ].join('\n'),
      [1],
    );
    expect(g.atoms[0]).toMatchObject({ symbol: 'O', charge: -1, map: 1, hCount: 1 });
  });
});
