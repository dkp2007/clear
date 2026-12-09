import { describe, expect, it } from 'vitest';
import {
  AnalyzeRequestSchema,
  MAX_ATTACHMENT_BYTES,
  SchemaValidationError,
  parseAndValidateGeminiOutput,
} from '../src/shared/schema.js';

function makeValidPayload() {
  return {
    summary: 'Tenant received a repair notice with conflicting dates for lease renewal.',
    urgency: {
      level: 'high',
      rationale: 'Water leak and near-term deadline require prompt follow-up.',
      isInference: true,
    },
    safetyNotice: {
      applicable: false,
      category: 'none',
      message: '',
    },
    facts: [
      {
        statement: 'Drywall work is requested for Thursday at 8am.',
        sourceQuote: 'Please move furniture before 8am Thursday for drywall cut.',
        sourceType: 'text',
      },
    ],
    inferencesAndSuggestions: [
      {
        statement: 'Management expects confirmation before sending the crew.',
        kind: 'inference',
        basis: 'Sender wrote "Need your confirmation today."',
      },
    ],
    unknownsAndContradictions: [
      {
        item: 'May 14 vs May 19 renewal deadline.',
        kind: 'contradiction',
        impact: 'Risk of missing the true renewal cutoff.',
      },
    ],
    actions: [
      {
        id: 'act-1',
        title: 'Confirm the Thursday 8am repair window',
        priority: 'now',
        details: 'Reply in writing to confirm entry details.',
        isSuggestion: true,
      },
    ],
    evidenceNote: 'Facts quote the input directly; urgency and actions are AI suggestions.',
  };
}

describe('ClearAnalysisSchema & parseAndValidateGeminiOutput', () => {
  it('accepts a valid structured payload', () => {
    const parsed = parseAndValidateGeminiOutput(JSON.stringify(makeValidPayload()));
    expect(parsed.summary).toContain('repair notice');
    expect(parsed.facts[0].sourceQuote).toContain('8am Thursday');
  });

  it('parses markdown-fenced JSON if valid against schema', () => {
    const wrapped = '```json\n' + JSON.stringify(makeValidPayload()) + '\n```';
    const parsed = parseAndValidateGeminiOutput(wrapped);
    expect(parsed.actions).toHaveLength(1);
  });

  it('rejects empty or whitespace-only responses', () => {
    expect(() => parseAndValidateGeminiOutput('')).toThrow(SchemaValidationError);
    try {
      parseAndValidateGeminiOutput('   ');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      expect((err as SchemaValidationError).code).toBe('MALFORMED_JSON');
    }
  });

  it('rejects malformed or truncated JSON', () => {
    try {
      parseAndValidateGeminiOutput('{"summary": "truncated response');
      expect.unreachable('Expected SchemaValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      expect((err as SchemaValidationError).code).toBe('MALFORMED_JSON');
    }
  });

  it('rejects non-object top-level JSON', () => {
    try {
      parseAndValidateGeminiOutput('["not", "an", "object"]');
      expect.unreachable('Expected SchemaValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      expect((err as SchemaValidationError).code).toBe('SCHEMA_MISMATCH');
    }
  });

  it('rejects facts missing supporting sourceQuote evidence', () => {
    const payload = makeValidPayload();
    payload.facts[0].sourceQuote = '';
    try {
      parseAndValidateGeminiOutput(JSON.stringify(payload));
      expect.unreachable('Expected SchemaValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      const schemaErr = err as SchemaValidationError;
      expect(schemaErr.code).toBe('SCHEMA_MISMATCH');
      expect(schemaErr.issues.some((i) => i.includes('sourceQuote'))).toBe(true);
    }
  });

  it('rejects incomplete responses missing required fields or actions', () => {
    const payload = makeValidPayload();
    payload.actions = [];
    try {
      parseAndValidateGeminiOutput(JSON.stringify(payload));
      expect.unreachable('Expected SchemaValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      expect((err as SchemaValidationError).code).toBe('SCHEMA_MISMATCH');
    }
  });

  it('rejects invalid enum values and non-inference urgency flags', () => {
    const payload = makeValidPayload() as Record<string, unknown>;
    payload.urgency = {
      level: 'extreme',
      rationale: 'Bad enum value.',
      isInference: false,
    };
    try {
      parseAndValidateGeminiOutput(JSON.stringify(payload));
      expect.unreachable('Expected SchemaValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      expect((err as SchemaValidationError).code).toBe('SCHEMA_MISMATCH');
    }
  });

  it('rejects applicable safetyNotice with category "none" or missing message', () => {
    const payload = makeValidPayload();
    payload.safetyNotice = {
      applicable: true,
      category: 'none',
      message: '',
    };
    expect(() => parseAndValidateGeminiOutput(JSON.stringify(payload))).toThrow(
      SchemaValidationError
    );
  });

  it('blocks invented emergency phone numbers not present in user input', () => {
    const payload = makeValidPayload();
    payload.safetyNotice = {
      applicable: true,
      category: 'emergency',
      message: 'Please call 911 immediately for help.',
    };
    try {
      parseAndValidateGeminiOutput(JSON.stringify(payload), 'Feeling dizzy and faint after standing.');
      expect.unreachable('Expected SchemaValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(SchemaValidationError);
      expect((err as SchemaValidationError).code).toBe('SAFETY_POLICY_VIOLATION');
    }
  });

  it('allows quoting an emergency number only if it appeared in user input', () => {
    const payload = makeValidPayload();
    payload.safetyNotice = {
      applicable: true,
      category: 'emergency',
      message: 'You asked whether to call 911; seek local emergency services right away.',
    };
    const parsed = parseAndValidateGeminiOutput(
      JSON.stringify(payload),
      'Severe chest tightness, should I call 911?'
    );
    expect(parsed.safetyNotice.applicable).toBe(true);
  });
});

describe('AnalyzeRequestSchema', () => {
  it('rejects empty submissions without text or file', () => {
    const res = AnalyzeRequestSchema.safeParse({ text: '   ' });
    expect(res.success).toBe(false);
  });

  it('accepts file-only submissions with valid MIME and base64', () => {
    const res = AnalyzeRequestSchema.safeParse({
      text: '',
      attachment: {
        fileName: 'notes.txt',
        mimeType: 'text/plain',
        data: Buffer.from('fake-png-bytes').toString('base64'),
        textPreview: 'quick notes',
      },
    });
    expect(res.success).toBe(true);
  });

  it('rejects files exceeding 5 MB', () => {
    const oversized = Buffer.alloc(MAX_ATTACHMENT_BYTES + 1024, 1).toString('base64');
    const res = AnalyzeRequestSchema.safeParse({
      text: 'See attached',
      attachment: {
        fileName: 'large.bin',
        mimeType: 'application/octet-stream',
        data: oversized,
      },
    });
    expect(res.success).toBe(false);
  });

  it('accepts realistic messy text submissions', () => {
    const inputs = [
      'Need to decide by Friday. Priya said 1:30, Sam said 3:00. Which timeline is valid?',
      'Photo attached only. Follow-up needed after conflicting dispatch notes.',
      'Lease email says May 14, addendum says May 19. Please structure next actions.',
    ];

    for (const input of inputs) {
      const res = AnalyzeRequestSchema.safeParse({ text: input });
      expect(res.success).toBe(true);
    }
  });
});
