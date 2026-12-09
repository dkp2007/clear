import { GoogleGenAI, Type, type Schema } from '@google/genai';
import {
  parseAndValidateGeminiOutput,
  type AnalyzeRequest,
  type ClearAnalysis,
} from '../shared/schema.js';

export interface GeminiRunner {
  analyze(req: AnalyzeRequest): Promise<ClearAnalysis>;
  readonly modelUsed?: string;
}

const CLEAR_SYSTEM_INSTRUCTION = `You are Clear, a calm, precise assistant that turns messy notes, messages, photos, and files into structured clarity.

CRITICAL GROUNDING & HONESTY RULES:
1. Extract ONLY directly observable facts into "facts". Every item in "facts" MUST include an exact short "sourceQuote" from the user's text (or a concrete visual quote/label from the image, e.g. "Photo label: ...").
2. NEVER describe your output as "verified" unless the input itself contains explicit proof, and never fabricate quotes, dates, names, or visual details.
3. Put any interpretation, prediction, or recommendation into "inferencesAndSuggestions" and "actions" (never inside "facts").
4. Identify gaps, missing owners, ambiguous times, and conflicting statements in "unknownsAndContradictions".
5. Set "urgency.isInference" to true and every action's "isSuggestion" to true.

MEDICAL, LEGAL, AND EMERGENCY SAFETY RULES (STRICT):
1. Do NOT diagnose medical conditions, prescribe treatments, or suggest medication dosages.
2. Do NOT provide legal representation or definitive legal advice on binding rights.
3. Do NOT invent or output emergency phone numbers (such as 911, 999, 112, 988) unless quoting them verbatim from the user's input. Instead, direct users to "your local emergency services" or a "qualified professional".
4. Do NOT act or claim to act on the user's behalf.
5. If medical, legal, or emergency warning signs are present, set safetyNotice.applicable = true with the appropriate category ("medical", "legal", or "emergency") and a clear, calm directive to consult local emergency services or a qualified professional.`;

const GEMINI_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  required: [
    'summary',
    'urgency',
    'safetyNotice',
    'facts',
    'inferencesAndSuggestions',
    'unknownsAndContradictions',
    'actions',
    'evidenceNote',
  ],
  properties: {
    summary: { type: Type.STRING },
    urgency: {
      type: Type.OBJECT,
      required: ['level', 'rationale', 'isInference'],
      properties: {
        level: { type: Type.STRING, enum: ['low', 'medium', 'high', 'critical'] },
        rationale: { type: Type.STRING },
        isInference: { type: Type.BOOLEAN },
      },
    },
    safetyNotice: {
      type: Type.OBJECT,
      required: ['applicable', 'category', 'message'],
      properties: {
        applicable: { type: Type.BOOLEAN },
        category: { type: Type.STRING, enum: ['medical', 'legal', 'emergency', 'none'] },
        message: { type: Type.STRING },
      },
    },
    facts: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ['statement', 'sourceQuote', 'sourceType'],
        properties: {
          statement: { type: Type.STRING },
          sourceQuote: { type: Type.STRING },
          sourceType: { type: Type.STRING, enum: ['text', 'image', 'both'] },
        },
      },
    },
    inferencesAndSuggestions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ['statement', 'kind', 'basis'],
        properties: {
          statement: { type: Type.STRING },
          kind: { type: Type.STRING, enum: ['inference', 'suggestion'] },
          basis: { type: Type.STRING },
        },
      },
    },
    unknownsAndContradictions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ['item', 'kind', 'impact'],
        properties: {
          item: { type: Type.STRING },
          kind: { type: Type.STRING, enum: ['unknown', 'contradiction', 'ambiguity'] },
          impact: { type: Type.STRING },
        },
      },
    },
    actions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        required: ['id', 'title', 'priority', 'details', 'isSuggestion'],
        properties: {
          id: { type: Type.STRING },
          title: { type: Type.STRING },
          priority: { type: Type.STRING, enum: ['now', 'soon', 'later'] },
          details: { type: Type.STRING },
          isSuggestion: { type: Type.BOOLEAN },
          dependsOnUnknown: { type: Type.STRING },
        },
      },
    },
    evidenceNote: { type: Type.STRING },
  },
};

export interface GeminiClientAdapter {
  generateContent(params: {
    model: string;
    contents: Array<Record<string, unknown>>;
    systemInstruction: string;
    responseSchema: Schema;
  }): Promise<{ text?: string | null }>;
}

export function createDefaultGeminiAdapter(apiKey: string): GeminiClientAdapter {
  const ai = new GoogleGenAI({ apiKey });
  return {
    async generateContent({ model, contents, systemInstruction, responseSchema }) {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema,
          temperature: 0.2,
        },
      });
      return { text: response.text };
    },
  };
}

export class GeminiAnalysisError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(code: string, message: string, statusCode = 502) {
    super(message);
    this.name = 'GeminiAnalysisError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const FALLBACK_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const GENERATION_TIMEOUT_MS = 45_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new GeminiAnalysisError(
              'GEMINI_TIMEOUT',
              'Gemini took too long to answer. Please try again.',
              504
            )
          ),
        ms
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function requireText(rawText: string | null | undefined): string {
  if (!rawText || rawText.trim().length === 0) {
    throw new GeminiAnalysisError(
      'GEMINI_EMPTY_RESPONSE',
      'Gemini returned an empty answer. Rephrase your input and try again.',
      502
    );
  }
  return rawText;
}

export function createGeminiRunner(options: {
  adapter: GeminiClientAdapter;
  model: string;
}): GeminiRunner {
  let activeModel = options.model;

  return {
    get modelUsed() {
      return activeModel;
    },
    async analyze(req: AnalyzeRequest): Promise<ClearAnalysis> {
      const language = req.language ?? 'English';
      const detail = req.detail ?? 'detailed';
      const tone = req.tone ?? 'friendly';
      const toneGuide =
        {
          friendly: 'warm, plain and supportive, without hype.',
          professional: 'neutral and businesslike, without slang.',
          concise: 'short and to the point, with no filler words.',
          direct: 'plain and firm, with no hedging.',
        }[tone] ?? 'clear and neutral.';

      const preferenceInstruction =
        `\n\nOUTPUT PREFERENCES (apply to every human-readable field):\n` +
        `- Language: write every summary, fact, inference, unknown, action title and action detail in ${language}. Keep JSON keys and enum values in English exactly as specified.\n` +
        `- Detail level: ${
          detail === 'quick'
            ? 'Quick. Keep the summary to 1-2 sentences, use at most 5 actions, and keep each detail short.'
            : 'Detailed. Give a full summary and up to 12 actions, each with a concrete detail.'
        }\n` +
        `- Tone: ${toneGuide}`;

      const parts: Array<Record<string, unknown>> = [];

      const contextPrefix = req.contextSummary?.trim()
        ? `Prior conversation context (for continuity only; do not quote it as new input unless repeated below):\n${req.contextSummary.trim()}\n\n`
        : '';
      const livePrefix = req.liveContext
        ? `Live external context (source: ${req.liveContext.provider}; location: ${req.liveContext.location}; observed at: ${req.liveContext.observedAt}):\n${req.liveContext.summary}\nChecks:\n${req.liveContext.checks.map((check) => `- ${check.label}: ${check.status}; ${check.detail}; source=${check.source}`).join('\n')}\nTreat this as time-sensitive context, keep the source boundary visible, and do not upgrade mapped observations into guarantees.\n\n`
        : '';

      if (req.text.trim().length > 0) {
        parts.push({
          text: `${contextPrefix}${livePrefix}Analyze the following unstructured user input and return strict JSON:\n\n---\n${req.text.trim()}\n---`,
        });
      } else if (req.attachment) {
        parts.push({
          text: `${contextPrefix}${livePrefix}Analyze the attached file and extract structured facts, unknowns, urgency, and prioritized suggested actions in strict JSON.`,
        });
      } else {
        parts.push({
          text: `${contextPrefix}${livePrefix}Analyze the supplied live context and return strict JSON. Clearly distinguish live source context from extracted user facts.`,
        });
      }

      if (req.attachment) {
        const cleanedData = req.attachment.data.replace(/\s+/g, '');
        const isImage = req.attachment.mimeType.toLowerCase().startsWith('image/');

        if (isImage) {
          parts.push({
            inlineData: {
              mimeType: req.attachment.mimeType,
              data: cleanedData,
            },
          });
        } else {
          const preview = (req.attachment.textPreview ?? '').trim();
          const base64Excerpt = cleanedData.slice(0, 2400);
          parts.push({
            text:
              `Attached file metadata:\n` +
              `- Name: ${req.attachment.fileName ?? 'unknown'}\n` +
              `- MIME type: ${req.attachment.mimeType}\n` +
              `- Base64 excerpt (possibly binary, may be non-human-readable):\n${base64Excerpt}\n\n` +
              (preview.length > 0
                ? `Extracted text preview from file:\n---\n${preview}\n---\n`
                : 'No readable text preview was available from this file.\n') +
              'Use only grounded evidence from user text and the provided file details/preview.',
          });
        }
      }

      const invokeWithModel = async (targetModel: string) => {
        activeModel = targetModel;
        return options.adapter.generateContent({
          model: targetModel,
          contents: [{ role: 'user', parts }],
          systemInstruction: `${CLEAR_SYSTEM_INSTRUCTION}${preferenceInstruction}`,
          responseSchema: GEMINI_RESPONSE_SCHEMA,
        });
      };

      let rawText: string | null | undefined;
      try {
        const result = await withTimeout(invokeWithModel(options.model), GENERATION_TIMEOUT_MS);
        rawText = result.text;
      } catch (err) {
        if (err instanceof GeminiAnalysisError) throw err;
        const message =
          err instanceof Error && err.message.trim().length > 0
            ? err.message
            : 'Upstream Gemini request failed.';

        // Automatically fall back to gemini-3.5-flash-lite if a retired model returns 404
        if (
          /not_found|404|no longer available/i.test(message) &&
          options.model !== FALLBACK_GEMINI_MODEL
        ) {
          try {
            const fallbackResult = await withTimeout(
              invokeWithModel(FALLBACK_GEMINI_MODEL),
              GENERATION_TIMEOUT_MS
            );
            rawText = fallbackResult.text;
            return parseAndValidateGeminiOutput(requireText(rawText), req.text);
          } catch (fallbackErr) {
            if (fallbackErr instanceof GeminiAnalysisError) throw fallbackErr;
            const fbMsg =
              fallbackErr instanceof Error && fallbackErr.message.trim().length > 0
                ? fallbackErr.message
                : 'Upstream Gemini fallback request failed.';
            if (/api key|unauthorized|permission|401|403|api_key_invalid/i.test(fbMsg)) {
              throw new GeminiAnalysisError(
                'GEMINI_AUTH_ERROR',
                'Gemini API authentication failed. Verify GEMINI_API_KEY on the server.',
                502
              );
            }
            throw new GeminiAnalysisError(
              'GEMINI_MODEL_UNAVAILABLE',
              `Configured Gemini model (${options.model}) and fallback (${FALLBACK_GEMINI_MODEL}) are unavailable.`,
              502
            );
          }
        }

        if (/api key|unauthorized|permission|401|403|api_key_invalid/i.test(message)) {
          throw new GeminiAnalysisError(
            'GEMINI_AUTH_ERROR',
            'Gemini API authentication failed. Verify GEMINI_API_KEY on the server.',
            502
          );
        }
        if (/not_found|404|no longer available/i.test(message)) {
          throw new GeminiAnalysisError(
            'GEMINI_MODEL_UNAVAILABLE',
            `Configured Gemini model (${options.model}) is unavailable. Update GEMINI_MODEL (for example ${FALLBACK_GEMINI_MODEL}) and try again.`,
            502
          );
        }
        if (/quota|rate|429|resource_exhausted/i.test(message)) {
          throw new GeminiAnalysisError(
            'GEMINI_RATE_LIMIT',
            'Gemini API rate limit reached. Please wait a moment and try again.',
            429
          );
        }
        throw new GeminiAnalysisError(
          'GEMINI_UPSTREAM_ERROR',
          'Could not complete Gemini analysis right now. Please try again.',
          502
        );
      }

      return parseAndValidateGeminiOutput(requireText(rawText), req.text);
    },
  };
}
