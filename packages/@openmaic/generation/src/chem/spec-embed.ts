/**
 * The chem spec (SMILES / reaction / arrows) travels inside the SVG it was
 * drawn from, so a slide's drawing can later be corrected and redrawn without
 * a new element type.
 */
const OPEN = '<metadata id="openmaic-chem"><![CDATA[';
const CLOSE = ']]></metadata>';

export function embedChemSpec(svg: string, spec: unknown): string {
  const json = JSON.stringify(spec).replace(/]]>/g, ']]\\u003e');
  return svg.replace(/<\/svg>\s*$/, `${OPEN}${json}${CLOSE}</svg>`);
}

export function extractChemSpec(svg: string): unknown | null {
  const start = svg.indexOf(OPEN);
  if (start < 0) return null;
  const end = svg.indexOf(CLOSE, start);
  if (end < 0) return null;
  try {
    return JSON.parse(svg.slice(start + OPEN.length, end));
  } catch {
    return null;
  }
}
