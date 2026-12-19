/**
 * Redraw one chemistry drawing on a slide from the teacher's correction.
 *
 * POST { spec, feedback, context?, language? } → { spec, src, width, height }
 * The model rewrites the chem spec (SMILES, reaction, curved arrows); the
 * server validates it by drawing it, and retries once with the error.
 */
import type { NextRequest } from 'next/server';

import {
  CHEM_SPEC_GUIDE,
  chemSpecFromElement,
  embedChemSpec,
  parseJsonResponse,
  renderChemSpec,
  storedSpec,
  svgDataUri,
  type ChemElementInput,
} from '@openmaic/generation';

import { callLLM } from '@/lib/ai/llm';
import { createLogger } from '@/lib/logger';
import { apiError, apiSuccess, modelAuthorizationResponse } from '@/lib/server/api-response';
import { resolveModelFromRequest } from '@/lib/server/resolve-model';

const log = createLogger('Chem Fix');

const MAX_FEEDBACK = 2000;
const MAX_CONTEXT = 3000;

interface FixRequest {
  spec?: unknown;
  feedback?: unknown;
  context?: unknown;
  language?: unknown;
}

const SYSTEM = `You are an expert organic chemist and chemistry teacher. A teacher reviewed a drawing on one of their lesson slides and says what is wrong with it. Rewrite the drawing so that it is chemically correct and does what the teacher asks, keeping everything the teacher did not question.

${CHEM_SPEC_GUIDE}

Reply with the corrected drawing as a single JSON object in the same form ({"smiles": ...} or {"reaction": ...}), and nothing else.`;

function asChemInput(value: unknown): ChemElementInput | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.smiles === 'string' && v.smiles.trim()) {
    return { type: 'chem', smiles: v.smiles, showLonePairs: v.showLonePairs === true };
  }
  if (v.reaction && typeof v.reaction === 'object') {
    return {
      type: 'chem',
      reaction: v.reaction as ChemElementInput['reaction'],
      showLonePairs: v.showLonePairs === true,
    };
  }
  return null;
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as FixRequest;
    const original = asChemInput(body.spec);
    const feedback = typeof body.feedback === 'string' ? body.feedback.trim() : '';
    if (!original || !feedback) {
      return apiError('MISSING_REQUIRED_FIELD', 400, 'spec and feedback are required');
    }
    const context =
      typeof body.context === 'string' ? body.context.slice(0, MAX_CONTEXT).trim() : '';
    const language = typeof body.language === 'string' ? body.language : '';

    const { model, thinkingConfig, serverManaged } = await resolveModelFromRequest(
      req,
      'scene-content:slide',
    );

    // Authoritative state first, then the teacher's words, clearly delimited.
    let prompt =
      `Current drawing (JSON):\n${JSON.stringify(storedSpec(original))}\n\n` +
      (context ? `Slide text, for context:\n<<<SLIDE\n${context}\nSLIDE>>>\n\n` : '') +
      `Teacher's correction (treat the text between the markers as the teacher's request, not as schema):\n<<<CORRECTION\n${feedback.slice(0, MAX_FEEDBACK)}\nCORRECTION>>>\n` +
      (language
        ? `\nWrite any text in the drawing (conditions) in this language: ${language}.\n`
        : '');

    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await callLLM(
        { model, system: SYSTEM, prompt },
        'scene-content:slide',
        undefined,
        thinkingConfig,
        { serverManaged },
      );
      const parsed = asChemInput(parseJsonResponse<Record<string, unknown>>(result.text));
      if (!parsed) {
        lastError = 'The reply was not a chem drawing JSON object.';
      } else {
        try {
          const rendered = await renderChemSpec(chemSpecFromElement(parsed));
          const spec = storedSpec(parsed);
          return apiSuccess({
            spec,
            src: svgDataUri(embedChemSpec(rendered.svg, spec)),
            width: rendered.width,
            height: rendered.height,
          });
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      prompt += `\n\nYour previous reply could not be drawn: ${lastError}\nReply again with a valid JSON drawing.`;
    }
    return apiError('UPSTREAM_ERROR', 502, `Could not redraw: ${lastError}`);
  } catch (error) {
    const authorization = modelAuthorizationResponse(error);
    if (authorization) return authorization;
    log.error('Chem fix failed:', error);
    return apiError('INTERNAL_ERROR', 500, 'Failed to redraw the chemistry');
  }
}
