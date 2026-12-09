import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { createGeminiRunner, type GeminiClientAdapter } from '../src/server/gemini.js';

interface InvokeResult {
  status: number;
  headers: Record<string, string>;
  bodyText: string;
  body: Record<string, any>;
}

/**
 * Invokes an Express app in-process without opening a TCP socket,
 * exercising the full middleware, JSON parser, routing, and error pipeline.
 */
function invokeApp(
  app: ReturnType<typeof createApp>,
  options: {
    method: 'GET' | 'POST';
    url: string;
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
  }
): Promise<InvokeResult> {
  return new Promise((resolve, reject) => {
    const reqStream = new Readable({
      read() {},
    });
    const rawPayload =
      options.rawBody !== undefined
        ? options.rawBody
        : options.body !== undefined
          ? JSON.stringify(options.body)
          : '';

    if (rawPayload.length > 0) {
      reqStream.push(Buffer.from(rawPayload, 'utf8'));
    }
    reqStream.push(null);

    const headers: Record<string, string> = {
      ...(options.headers ?? {}),
    };
    if (rawPayload.length > 0) {
      headers['content-type'] = headers['content-type'] ?? 'application/json';
      headers['content-length'] = Buffer.byteLength(rawPayload).toString();
    }

    const mockSocket = Object.assign(new PassThrough(), {
      remoteAddress: '127.0.0.1',
    });

    const req = Object.assign(reqStream, {
      method: options.method,
      url: options.url,
      headers,
      connection: mockSocket,
      socket: mockSocket,
    }) as unknown as IncomingMessage;

    const chunks: Buffer[] = [];
    const responseHeaders: Record<string, string> = {};
    let statusCode = 200;

    const res = new EventEmitter() as any;

    res.statusCode = 200;
    res.setHeader = (name: string, value: string | string[]) => {
      responseHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      return res;
    };
    res.getHeader = (name: string) => responseHeaders[name.toLowerCase()];
    res.removeHeader = (name: string) => {
      delete responseHeaders[name.toLowerCase()];
    };
    res.writeHead = (code: number, hdrs?: Record<string, string | string[]>) => {
      statusCode = code;
      res.statusCode = code;
      if (hdrs && typeof hdrs === 'object') {
        for (const [k, v] of Object.entries(hdrs)) {
          res.setHeader(k, v);
        }
      }
      return res;
    };
    res.write = (chunk: string | Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    };
    res.end = (chunk?: string | Buffer | (() => void)) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      statusCode = res.statusCode;
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let parsed: Record<string, any> = {};
      try {
        parsed = bodyText ? (JSON.parse(bodyText) as Record<string, any>) : {};
      } catch {
        parsed = {};
      }
      res.emit('finish');
      resolve({
        status: statusCode,
        headers: responseHeaders,
        bodyText,
        body: parsed,
      });
      return res;
    };

    app(req as any, res, (err?: unknown) => {
      if (err) reject(err);
    });
  });
}

function createValidGeminiJson(override: Record<string, unknown> = {}) {
  return JSON.stringify({
    summary: 'Patient note mentions missed morning dose and upcoming lab draw at 9am.',
    urgency: {
      level: 'medium',
      rationale: 'Schedule coordination is needed before tomorrow morning.',
      isInference: true,
    },
    safetyNotice: {
      applicable: true,
      category: 'medical',
      message:
        'Clear cannot provide dosing advice. Contact your prescribing clinician or pharmacist regarding missed doses.',
    },
    facts: [
      {
        statement: 'A lab draw is scheduled for 9am.',
        sourceQuote: 'lab draw at 9am tomorrow',
        sourceType: 'text',
      },
    ],
    inferencesAndSuggestions: [
      {
        statement: 'Check whether fasting is required before the 9am lab.',
        kind: 'suggestion',
        basis: 'Morning lab draws sometimes require fasting.',
      },
    ],
    unknownsAndContradictions: [
      {
        item: 'Whether fasting is needed before the lab draw is unstated.',
        kind: 'unknown',
        impact: 'Eating beforehand could require rescheduling the test.',
      },
    ],
    actions: [
      {
        id: 'a1',
        title: 'Call the clinic or pharmacist about the missed dose and fasting rules',
        priority: 'now',
        details: 'Ask before taking any catch-up dose or eating breakfast.',
        isSuggestion: true,
      },
    ],
    evidenceNote: 'Facts cite the pasted note directly; steps are suggestions only.',
    ...override,
  });
}

describe('Clear HTTP API', () => {
  it('reports configured: false on /api/health when GEMINI_API_KEY is absent', async () => {
    const app = createApp({ apiKey: '' });
    const res = await invokeApp(app, { method: 'GET', url: '/api/health' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      configured: false,
      storage: 'none',
    });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('rejects empty submissions with 400 INVALID_INPUT', async () => {
    const app = createApp({ apiKey: '' });
    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: '   ' },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_INPUT');
  });

  it('rejects malformed JSON request bodies with 400 INVALID_JSON', async () => {
    const app = createApp({ apiKey: '' });
    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      rawBody: '{"text": "unterminated',
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('returns 503 API_KEY_MISSING when GEMINI_API_KEY is absent', async () => {
    const app = createApp({ apiKey: '' });
    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: 'Need help organizing these notes.' },
    });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('API_KEY_MISSING');
  });

  it('returns Gemini analysis when adapter produces valid schema-compliant JSON', async () => {
    const mockAdapter: GeminiClientAdapter = {
      async generateContent() {
        return { text: createValidGeminiJson() };
      },
    };
    const app = createApp({
      apiKey: 'test-secret-key',
      model: 'gemini-3.5-flash-lite',
      geminiRunner: createGeminiRunner({ adapter: mockAdapter, model: 'gemini-3.5-flash-lite' }),
    });

    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: 'Missed pill this morning, lab draw at 9am tomorrow.' },
    });

    expect(res.status).toBe(200);
    expect(res.body.meta.model).toBe('gemini-3.5-flash-lite');
    expect(res.body.meta.stored).toBe(false);
    expect(res.body.analysis.facts[0].sourceQuote).toBe('lab draw at 9am tomorrow');
  });

  it('blocks malformed JSON returned by Gemini with 502 MALFORMED_JSON', async () => {
    const mockAdapter: GeminiClientAdapter = {
      async generateContent() {
        return { text: '{"summary": "cut off mid sentence' };
      },
    };
    const app = createApp({
      apiKey: 'test-secret-key',
      geminiRunner: createGeminiRunner({ adapter: mockAdapter, model: 'gemini-3.5-flash-lite' }),
    });

    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: 'Some messy note' },
    });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('MALFORMED_JSON');
  });

  it('blocks incomplete Gemini output missing required fields with 502 SCHEMA_MISMATCH', async () => {
    const mockAdapter: GeminiClientAdapter = {
      async generateContent() {
        return { text: createValidGeminiJson({ actions: [] }) };
      },
    };
    const app = createApp({
      apiKey: 'test-secret-key',
      geminiRunner: createGeminiRunner({ adapter: mockAdapter, model: 'gemini-3.5-flash-lite' }),
    });

    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: 'Some messy note' },
    });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('SCHEMA_MISMATCH');
    expect(Array.isArray(res.body.error.issues)).toBe(true);
  });

  it('blocks Gemini output that invents emergency phone numbers with 502 SAFETY_POLICY_VIOLATION', async () => {
    const mockAdapter: GeminiClientAdapter = {
      async generateContent() {
        return {
          text: createValidGeminiJson({
            safetyNotice: {
              applicable: true,
              category: 'emergency',
              message: 'Call 911 right now.',
            },
          }),
        };
      },
    };
    const app = createApp({
      apiKey: 'test-secret-key',
      geminiRunner: createGeminiRunner({ adapter: mockAdapter, model: 'gemini-3.5-flash-lite' }),
    });

    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: 'Ankle swollen and dizzy standing up.' },
    });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('SAFETY_POLICY_VIOLATION');
  });

  it('automatically falls back to gemini-3.5-flash-lite when configured model returns 404', async () => {
    const requestedModels: string[] = [];
    const mockAdapter: GeminiClientAdapter = {
      async generateContent({ model }) {
        requestedModels.push(model);
        if (model === 'gemini-2.5-flash') {
          throw new Error(
            '{"error":{"code":404,"message":"models/gemini-2.5-flash is no longer available","status":"NOT_FOUND"}}'
          );
        }
        return { text: createValidGeminiJson() };
      },
    };
    const app = createApp({
      apiKey: 'test-secret-key',
      model: 'gemini-2.5-flash',
      geminiRunner: createGeminiRunner({ adapter: mockAdapter, model: 'gemini-2.5-flash' }),
    });

    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: 'Lab draw at 9am tomorrow.' },
    });

    expect(res.status).toBe(200);
    expect(requestedModels).toEqual(['gemini-2.5-flash', 'gemini-3.5-flash-lite']);
    expect(res.body.meta.model).toBe('gemini-3.5-flash-lite');
  });

  it('never leaks API key or raw stack on upstream Gemini errors', async () => {
    const mockAdapter: GeminiClientAdapter = {
      async generateContent() {
        throw new Error('401 Unauthorized: API key test-secret-key invalid');
      },
    };
    const app = createApp({
      apiKey: 'test-secret-key',
      geminiRunner: createGeminiRunner({ adapter: mockAdapter, model: 'gemini-3.5-flash-lite' }),
    });

    const res = await invokeApp(app, {
      method: 'POST',
      url: '/api/analyze',
      body: { text: 'Test note' },
    });

    expect(res.status).toBe(502);
    expect(res.body.error.code).toBe('GEMINI_AUTH_ERROR');
    expect(res.bodyText).not.toContain('test-secret-key');
  });

  it('rate limits analyze requests per client window', async () => {
    const mockAdapter: GeminiClientAdapter = {
      async generateContent() {
        return { text: createValidGeminiJson() };
      },
    };
    const app = createApp({
      apiKey: 'test-secret-key',
      geminiRunner: createGeminiRunner({ adapter: mockAdapter, model: 'gemini-3.5-flash-lite' }),
      analyzeRateLimit: { maxRequests: 1, windowMs: 60_000 },
    });
    const request = { method: 'POST' as const, url: '/api/analyze', body: { text: 'Test note' } };

    const first = await invokeApp(app, request);
    const second = await invokeApp(app, request);

    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe('RATE_LIMITED');
    expect(second.headers['retry-after']).toBeDefined();
  });
});
