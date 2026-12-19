/** Compact guide to the chem element, for prompts that edit one drawing. */
export const CHEM_SPEC_GUIDE = `A chem drawing is JSON in one of two forms.

Single molecule: {"smiles": "<valid SMILES>"}

Reaction / mechanism:
{"reaction": {
  "reactants": ["<SMILES>", ...],
  "intermediates": [["<SMILES>", ...], ...],   // optional, one list per stage
  "products": ["<SMILES>", ...],
  "conditions": "<text over the arrow>" or ["<arrow 1>", "<arrow 2>"],
  "arrow": "forward" | "equilibrium" | "resonance" | "retro",
  "arrows": [ {"from": <atom map> | [a, b], "to": <atom map> | [a, b], "electrons": "pair" | "single", "stage": 0} ],
  "partialCharges": [[<atom map>, "+" | "-"]]
}, "showLonePairs": false}

Rules:
- Number every atom that a curved arrow touches with an atom map in the SMILES ([CH3:2], [Br:3], [OH-:1]); use the same number for that atom in every stage.
- "from" is an atom (its lone pair) or a bond [a, b]; "to" is an atom (receives the electrons / new bond) or a bond [a, b] (new π bond). "pair" = full arrowhead, "single" = fishhook (radicals).
- "stage" is the stage the arrow is drawn on: 0 = reactants, 1 = first intermediate, and so on. Arrows must only use atoms present in that stage.
- Write a hydrogen that moves as an explicit atom ([H:4]).
- Formal charges go in the SMILES ([O-], [NH3+], [C+]). Stereochemistry with @/@@.
- SMILES must be valid and chemically correct (balanced charges, correct valences).`;
