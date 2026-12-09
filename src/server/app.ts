import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import compression from 'compression';
import {
  AnalyzeRequestSchema,
  AnalyzeResponseSchema,
  SchemaValidationError,
  type ClearAnalysis,
} from '../shared/schema.js';
import {
  createDefaultGeminiAdapter,
  createGeminiRunner,
  FALLBACK_GEMINI_MODEL,
  GeminiAnalysisError,
  type GeminiRunner,
} from './gemini.js';
import { createRateLimiter, type RateLimitOptions } from './rateLimit.js';
import { fetchLiveWeather } from './liveWeather.js';
import { verifyLiveInput } from './liveVerification.js';

export interface AppOptions {
  apiKey?: string;
  model?: string;
  geminiRunner?: GeminiRunner;
  staticDir?: string;
  analyzeRateLimit?: Partial<RateLimitOptions>;
}

type ClearAnalysisWithModel = ClearAnalysis & { __modelUsed?: string };

export function createApp(options: AppOptions = {}) {
  const app = express();

  const resolveRuntimeConfig = () => {
    const apiKey = (
      options.apiKey ??
      process.env.GEMINI_API_KEY ??
      ''
    ).trim();
    const model =
      (
        options.model ??
        process.env.GEMINI_MODEL ??
        FALLBACK_GEMINI_MODEL
      ).trim() || FALLBACK_GEMINI_MODEL;

    const runner: GeminiRunner | null =
      options.geminiRunner ??
      (apiKey.length > 0
        ? createGeminiRunner({
            adapter: createDefaultGeminiAdapter(apiKey),
            model,
          })
        : null);

    return { model, runner };
  };

  // Resolve configuration once so the Gemini client is reused across requests.
  const runtimeConfig = resolveRuntimeConfig();
  const analyzeRateLimit = createRateLimiter({
    windowMs: options.analyzeRateLimit?.windowMs ?? 60_000,
    maxRequests: options.analyzeRateLimit?.maxRequests ?? 10,
  });
  const liveWeatherRateLimit = createRateLimiter({ windowMs: 60_000, maxRequests: 30 });

  app.disable('x-powered-by');
  app.use(compression());

  // Privacy & security headers; never store or cache submissions
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      configured: Boolean(runtimeConfig.runner),
      model: runtimeConfig.model,
      storage: 'none',
    });
  });

  app.get('/api/live-weather', liveWeatherRateLimit, async (req, res, next) => {
    const location = typeof req.query.location === 'string' ? req.query.location.trim() : '';
    if (location.length < 2 || location.length > 160) {
      res.status(400).json({
        error: { code: 'INVALID_LOCATION', message: 'Provide a location between 2 and 160 characters.' },
      });
      return;
    }
    try {
      res.json({ liveContext: await fetchLiveWeather(location) });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/analyze', analyzeRateLimit, async (req, res, next) => {
    try {
      const parsedReq = AnalyzeRequestSchema.safeParse(req.body);
      if (!parsedReq.success) {
        const issues = parsedReq.error.issues.map((issue) => {
          const field = issue.path.length > 0 ? issue.path.join('.') : 'request';
          return `${field}: ${issue.message}`;
        });
        res.status(400).json({
          error: {
            code: 'INVALID_INPUT',
            message: issues[0] ?? 'Please check your input and try again.',
            issues,
          },
        });
        return;
      }

      if (!runtimeConfig.runner) {
        res.status(503).json({
          error: {
            code: 'API_KEY_MISSING',
            message:
              'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to .env and try again.',
          },
        });
        return;
      }

      const detectedLiveContext = parsedReq.data.liveContext ?? (await verifyLiveInput(parsedReq.data.text));
      const analysis = await runtimeConfig.runner.analyze({
        ...parsedReq.data,
        liveContext: detectedLiveContext ?? undefined,
      });
      const modelUsed = (analysis as ClearAnalysisWithModel).__modelUsed ?? runtimeConfig.runner.modelUsed ?? runtimeConfig.model;
      const payload = AnalyzeResponseSchema.parse({
        analysis,
        meta: {
          model: modelUsed,
          processedAt: new Date().toISOString(),
          stored: false,
          liveContext: detectedLiveContext ?? undefined,
        },
      });
      res.json(payload);
    } catch (err) {
      next(err);
    }
  });

  // Serve static production client assets if built
  const staticDir = options.staticDir ?? path.resolve(process.cwd(), 'dist/public');
  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir, {
      maxAge: '1y',
      immutable: true,
      setHeaders: (res, filePath) => {
        if (path.basename(filePath) === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  // Error handler (never leaks raw stack traces or API keys)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Request body must be valid JSON.',
        },
      });
      return;
    }

    if (err instanceof SchemaValidationError) {
      res.status(502).json({
        error: {
          code: err.code,
          message: err.message,
          issues: err.issues,
        },
      });
      return;
    }

    if (err instanceof GeminiAnalysisError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
        },
      });
      return;
    }

    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
      res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Submission exceeds maximum payload size (10 MB). Please upload a smaller file.',
        },
      });
      return;
    }

    // Log the cause on the server; the client gets a neutral message.
    console.error(
      '[api] Unexpected error:',
      err instanceof Error ? `${err.name}: ${err.message}` : err
    );
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected server error occurred.',
      },
    });
  });

  return app;
}
