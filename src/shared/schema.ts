import { z } from 'zod';

export const MAX_TEXT_LENGTH = 20_000;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB

export const SUPPORTED_LANGUAGES = [
  'English',
  'Spanish',
  'French',
  'German',
  'Hindi',
  'Portuguese',
  'Arabic',
  'Japanese',
  'Chinese',
] as const;

export const FileAttachmentSchema = z.object({
  fileName: z.string().trim().min(1).max(240).optional(),
  mimeType: z.string().trim().min(1).max(160),
  data: z
    .string()
    .min(1, 'File data cannot be empty.')
    .refine(
      (val) => /^[A-Za-z0-9+/=]+$/.test(val.replace(/\s+/g, '')),
      'File data must be valid base64.'
    )
    .refine((val) => {
      const cleaned = val.replace(/\s+/g, '');
      const estimatedBytes = Math.floor((cleaned.length * 3) / 4);
      return estimatedBytes <= MAX_ATTACHMENT_BYTES;
    }, 'Uploaded file exceeds the 5 MB size limit.'),
  textPreview: z.string().max(12_000).optional(),
});

export const AnalyzeRequestSchema = z
  .object({
    text: z
      .string()
      .max(MAX_TEXT_LENGTH, `Input text must be ${MAX_TEXT_LENGTH.toLocaleString()} characters or fewer.`)
      .optional()
      .default(''),
    attachment: FileAttachmentSchema.optional(),
    liveContext: z
      .object({
        provider: z.string().trim().min(1).max(200),
        location: z.string().trim().min(1).max(240),
        observedAt: z.string().datetime(),
        summary: z.string().trim().min(1).max(1200),
        checks: z.array(z.object({
          label: z.string().trim().min(1).max(80),
          status: z.enum(['observed', 'not-found', 'unavailable', 'not-verified']),
          detail: z.string().trim().min(1).max(400),
          source: z.string().trim().min(1).max(200),
        })).max(8),
      })
      .optional(),
    contextSummary: z.string().max(1000).optional(),
    language: z.enum(SUPPORTED_LANGUAGES).optional().default('English'),
    detail: z.enum(['quick', 'detailed']).optional().default('detailed'),
    tone: z.enum(['friendly', 'professional', 'concise', 'direct']).optional().default('friendly'),
  })
  .superRefine((data, ctx) => {
    const hasText = data.text.trim().length > 0;
    const hasAttachment = Boolean(data.attachment);
    if (!hasText && !hasAttachment) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['text'],
        message: 'Paste some text or upload a file before analyzing.',
      });
    }
  });

export const FactItemSchema = z.object({
  statement: z
    .string()
    .trim()
    .min(3, 'Fact statement must be at least 3 characters.')
    .max(400),
  sourceQuote: z
    .string()
    .trim()
    .min(2, 'Every extracted fact must include supporting input evidence.')
    .max(300),
  sourceType: z.enum(['text', 'image', 'both']),
});

export const InferenceItemSchema = z.object({
  statement: z.string().trim().min(3).max(400),
  kind: z.enum(['inference', 'suggestion']),
  basis: z.string().trim().min(3).max(300),
});

export const UnknownItemSchema = z.object({
  item: z.string().trim().min(3).max(400),
  kind: z.enum(['unknown', 'contradiction', 'ambiguity']),
  impact: z.string().trim().min(3).max(300),
});

export const ActionItemSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(3).max(160),
  priority: z.enum(['now', 'soon', 'later']),
  details: z.string().trim().min(3).max(400),
  isSuggestion: z.literal(true),
  dependsOnUnknown: z.string().trim().max(200).optional(),
});

export const SafetyNoticeSchema = z
  .object({
    applicable: z.boolean(),
    category: z.enum(['medical', 'legal', 'emergency', 'none']),
    message: z.string().trim().max(600),
  })
  .superRefine((val, ctx) => {
    if (val.applicable && val.category === 'none') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['category'],
        message: 'Applicable safety notice must specify medical, legal, or emergency category.',
      });
    }
    if (val.applicable && val.message.trim().length < 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['message'],
        message: 'Applicable safety notice must include clear guidance.',
      });
    }
  });

export const ClearAnalysisSchema = z.object({
  summary: z.string().trim().min(10, 'Summary is too short.').max(800),
  urgency: z.object({
    level: z.enum(['low', 'medium', 'high', 'critical']),
    rationale: z.string().trim().min(5).max(400),
    isInference: z.literal(true),
  }),
  safetyNotice: SafetyNoticeSchema,
  facts: z.array(FactItemSchema).max(20),
  inferencesAndSuggestions: z.array(InferenceItemSchema).max(15),
  unknownsAndContradictions: z.array(UnknownItemSchema).max(15),
  actions: z
    .array(ActionItemSchema)
    .min(1, 'At least one prioritized action is required.')
    .max(15),
  evidenceNote: z.string().trim().min(10).max(400),
});

export const AnalyzeResponseSchema = z.object({
  analysis: ClearAnalysisSchema,
  meta: z.object({
    model: z.string(),
    processedAt: z.string(),
    stored: z.literal(false),
    liveContext: z
      .object({
        provider: z.string().trim().min(1).max(200),
        location: z.string().trim().min(1).max(240),
        observedAt: z.string().datetime(),
        summary: z.string().trim().min(1).max(1200),
        checks: z.array(z.object({
          label: z.string().trim().min(1).max(80),
          status: z.enum(['observed', 'not-found', 'unavailable', 'not-verified']),
          detail: z.string().trim().min(1).max(400),
          source: z.string().trim().min(1).max(200),
        })).max(8),
      })
      .optional(),
  }),
});

export type FileAttachment = z.infer<typeof FileAttachmentSchema>;
export type AnalyzeRequest = z.infer<typeof AnalyzeRequestSchema>;
export interface LiveContext {
  provider: string;
  location: string;
  observedAt: string;
  summary: string;
  checks: Array<{
    label: string;
    status: 'observed' | 'not-found' | 'unavailable' | 'not-verified';
    detail: string;
    source: string;
  }>;
}
export type FactItem = z.infer<typeof FactItemSchema>;
export type InferenceItem = z.infer<typeof InferenceItemSchema>;
export type UnknownItem = z.infer<typeof UnknownItemSchema>;
export type ActionItem = z.infer<typeof ActionItemSchema>;
export type SafetyNotice = z.infer<typeof SafetyNoticeSchema>;
export type ClearAnalysis = z.infer<typeof ClearAnalysisSchema>;
export type AnalyzeResponse = z.infer<typeof AnalyzeResponseSchema>;

export class SchemaValidationError extends Error {
  public readonly code: 'MALFORMED_JSON' | 'SCHEMA_MISMATCH' | 'SAFETY_POLICY_VIOLATION';
  public readonly issues: string[];

  constructor(
    code: 'MALFORMED_JSON' | 'SCHEMA_MISMATCH' | 'SAFETY_POLICY_VIOLATION',
    message: string,
    issues: string[] = []
  ) {
    super(message);
    this.name = 'SchemaValidationError';
    this.code = code;
    this.issues = issues;
  }
}

const EMERGENCY_NUMBER_PATTERN = /\b(?:911|999|112|000|100|101|102|108|988)\b/g;

/**
 * Checks whether the model output introduces standard emergency shortcodes
 * that did not appear in the original user text, preventing fabricated emergency numbers.
 */
export function findInventedEmergencyNumbers(
  analysis: ClearAnalysis,
  originalUserText: string
): string[] {
  const userMatches = new Set(originalUserText.match(EMERGENCY_NUMBER_PATTERN) ?? []);
  const serialized = JSON.stringify({
    summary: analysis.summary,
    urgency: analysis.urgency,
    safetyNotice: analysis.safetyNotice,
    inferencesAndSuggestions: analysis.inferencesAndSuggestions,
    actions: analysis.actions,
  });
  const outputMatches = serialized.match(EMERGENCY_NUMBER_PATTERN) ?? [];
  const invented = outputMatches.filter((num) => !userMatches.has(num));
  return Array.from(new Set(invented));
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

/**
 * Parses raw Gemini text output and strictly validates it against ClearAnalysisSchema.
 * Throws SchemaValidationError on malformed JSON, missing/invalid fields, or safety violations.
 */
export function parseAndValidateGeminiOutput(
  rawText: string,
  originalUserText = ''
): ClearAnalysis {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new SchemaValidationError(
      'MALFORMED_JSON',
      'Model returned an empty response.',
      ['Response body was empty.']
    );
  }

  const candidate = stripJsonCodeFence(rawText);

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Invalid JSON syntax';
    throw new SchemaValidationError(
      'MALFORMED_JSON',
      'Model output could not be parsed as valid JSON.',
      [detail]
    );
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new SchemaValidationError(
      'SCHEMA_MISMATCH',
      'Model output must be a JSON object matching the Clear schema.',
      ['Top-level value is not an object.']
    );
  }

  const result = ClearAnalysisSchema.safeParse(parsed);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'root';
      return `${path}: ${issue.message}`;
    });
    throw new SchemaValidationError(
      'SCHEMA_MISMATCH',
      'Model output failed strict schema validation.',
      issues
    );
  }

  const inventedNumbers = findInventedEmergencyNumbers(result.data, originalUserText);
  if (inventedNumbers.length > 0) {
    throw new SchemaValidationError(
      'SAFETY_POLICY_VIOLATION',
      'Model output contained ungrounded emergency numbers.',
      [
        `Output referenced emergency numbers (${inventedNumbers.join(', ')}) not present in the input. Direct users to local emergency services instead.`,
      ]
    );
  }

  return result.data;
}
