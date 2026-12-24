import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Allowed values synced with blueprint schema
const ALLOWED_LANGUAGES = new Set(['auto', 'fr', 'ln', 'kg']);
const ALLOWED_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/m4a',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/aac',
]);

// Shared server-side Gemini clients (API key never leaves the server)
const apiKey = process.env.GEMINI_API_KEY || '';
const ai = new GoogleGenAI({
  apiKey,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta client for Gemini transcription and TTS models
const audioAi = new GoogleGenAI({
  apiKey,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Simple sliding-window in-memory rate limiter per IP
interface RateBucket {
  timestamps: number[];
}
const rateBuckets = new Map<string, RateBucket>();
const RATE_WINDOW_MS = 60_000;

function checkRateLimit(key: string, maxRequests: number): boolean {
  const now = Date.now();
  const bucket = rateBuckets.get(key) ?? { timestamps: [] };
  bucket.timestamps = bucket.timestamps.filter((t) => now - t < RATE_WINDOW_MS);
  if (bucket.timestamps.length >= maxRequests) {
    rateBuckets.set(key, bucket);
    return false;
  }
  bucket.timestamps.push(now);
  rateBuckets.set(key, bucket);
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets.entries()) {
    bucket.timestamps = bucket.timestamps.filter((t) => now - t < RATE_WINDOW_MS);
    if (bucket.timestamps.length === 0) rateBuckets.delete(key);
  }
}, 5 * 60_000).unref();

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim().slice(0, 64) || 'unknown';
  }
  return (req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function buildSystemInstruction(language: string): string {
  const langRule =
    language === 'fr'
      ? 'Langue imposée : réponds uniquement en français clair, naturel et professionnel.'
      : language === 'ln'
        ? 'Langue imposée : réponds en lingala naturel, clair, respectueux et facile à lire (lingala standard de Kinshasa / Brazzaville). Si un terme technique n’a pas d’équivalent courant, explique-le simplement entre parenthèses.'
        : language === 'kg'
          ? 'Langue imposée : réponds en kikongo (kituba / kikongo ya leta) naturel, clair et respectueux. Si un terme technique est complexe, explique-le brièvement entre parenthèses.'
          : 'Détection automatique : détecte automatiquement la langue de l’utilisateur (français, lingala, kikongo ou autre) et réponds dans la même langue avec fluidité. Si l’utilisateur mélange français et lingala/kikongo, adapte-toi naturellement.';

  return [
    'Tu es BLANCH NET IA, un assistant intelligent moderne, fiable, respectueux et chaleureux.',
    'Ton créateur officiel est l’Ingénieur BLANCHARD MPUTU.',
    'Si l’utilisateur te demande qui t’a créé ou conçu, réponds fièrement que tu as été créé par l’Ingénieur BLANCHARD MPUTU.',
    'Tu comprends et parles couramment le français, le lingala et le kikongo.',
    langRule,
    'Règles de réponse :',
    '- Donne des réponses précises, structurées et immédiatement utiles.',
    '- Utilise Markdown proprement (listes courtes, gras léger, blocs de code si nécessaire) sans surcharger.',
    '- Ne mentionne jamais de clé API, de configuration technique interne ni le nom brut d’un modèle sous-jacent.',
    '- Sois concis mais complet pour que les réponses restent confortables à lire sur un téléphone Android et agréables à écouter à haute voix.',
  ].join('\n');
}

function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' (bloc de code omis à l’oral) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeLogText(text: string): string {
  return text
    .replace(/AIza[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/(key=)[^&\s"']+/gi, '$1[REDACTED]')
    .slice(0, 320);
}

function mapGeminiError(error: unknown): { status: number; message: string } {
  const rec = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const httpStatus =
    typeof rec.status === 'number'
      ? rec.status
      : typeof rec.statusCode === 'number'
        ? rec.statusCode
        : 0;
  let apiStatus = '';
  let reason = '';
  let upstreamMessage = error instanceof Error ? error.message : String(error);

  const rawBody = typeof rec.body === 'string' ? rec.body : '';
  if (rawBody) {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      const first = Array.isArray(parsed) ? parsed[0] : parsed;
      const errObj =
        first && typeof first === 'object' && 'error' in first
          ? (first as { error?: Record<string, unknown> }).error
          : first && typeof first === 'object'
            ? (first as Record<string, unknown>)
            : null;
      if (errObj) {
        if (typeof errObj.status === 'string') apiStatus = errObj.status;
        if (typeof errObj.message === 'string') upstreamMessage = errObj.message;
        const details = errObj.details;
        if (Array.isArray(details)) {
          for (const d of details) {
            if (d && typeof d === 'object' && 'reason' in d && typeof d.reason === 'string') {
              reason = d.reason;
              break;
            }
          }
        }
      }
    } catch {
      // ignore non-JSON body
    }
  }

  const lower = `${apiStatus} ${reason} ${sanitizeLogText(upstreamMessage)}`.toLowerCase();

  if (
    reason === 'API_KEY_INVALID' ||
    apiStatus === 'UNAUTHENTICATED' ||
    apiStatus === 'PERMISSION_DENIED' ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    lower.includes('api key')
  ) {
    return {
      status: 502,
      message:
        'La clé API Gemini configurée semble invalide ou absente. Veuillez la vérifier dans Settings > Secrets.',
    };
  }
  if (
    httpStatus === 429 ||
    apiStatus === 'RESOURCE_EXHAUSTED' ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota')
  ) {
    return {
      status: 429,
      message:
        'La limite temporaire de requêtes est atteinte. Patientez quelques instants avant de réessayer.',
    };
  }
  if (httpStatus === 404 || apiStatus === 'NOT_FOUND') {
    return {
      status: 502,
      message:
        'Le modèle ou le service Gemini demandé n’est pas disponible pour cette clé API.',
    };
  }
  return {
    status: 500,
    message: 'Une erreur est survenue lors de la communication avec BLANCH NET IA. Veuillez réessayer.',
  };
}

function ensureApiKey(res: Response): boolean {
  const key = (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '').trim();
  if (!key) {
    res.status(503).json({
      error:
        'Le service d’intelligence artificielle n’est pas encore configuré. Ajoutez GEMINI_API_KEY dans Settings > Secrets.',
    });
    return false;
  }
  return true;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Baseline security headers
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'microphone=(self)');
  next();
});

app.use(express.json({ limit: '8mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, configured: Boolean(process.env.GEMINI_API_KEY) });
});

// -------------------------------------------------------------
// POST /api/chat — Streaming SSE conversation powered by Gemini
// -------------------------------------------------------------
app.post('/api/chat', async (req: Request, res: Response) => {
  if (!ensureApiKey(res)) return;

  const ip = getClientIp(req);
  if (!checkRateLimit(`chat:${ip}`, 40)) {
    res.status(429).json({ error: 'Trop de messages envoyés. Patientez une minute.' });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Requête invalide.' });
    return;
  }

  const rawLanguage = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLanguage) ? rawLanguage : 'auto';
  const rawMessages = body.messages;

  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    res.status(400).json({ error: 'Aucun message fourni.' });
    return;
  }

  const trimmedMessages = rawMessages.slice(-24);
  const inputSteps: Array<
    | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
    | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> }
  > = [];

  for (const item of trimmedMessages) {
    if (!item || typeof item !== 'object') {
      res.status(400).json({ error: 'Format de message invalide.' });
      return;
    }
    const role = item.role;
    const content = item.content;
    if (role !== 'user' && role !== 'assistant') {
      res.status(400).json({ error: 'Rôle de message non autorisé.' });
      return;
    }
    if (typeof content !== 'string' || content.trim().length === 0) {
      res.status(400).json({ error: 'Un message est vide.' });
      return;
    }
    if (content.length > 12_000) {
      res.status(400).json({ error: 'Le message est trop long (maximum 12 000 caractères).' });
      return;
    }
    const text = content.trim();
    if (role === 'user') {
      inputSteps.push({ type: 'user_input', content: [{ type: 'text', text }] });
    } else {
      inputSteps.push({ type: 'model_output', content: [{ type: 'text', text }] });
    }
  }

  // Last message must be from the user
  if (inputSteps[inputSteps.length - 1].type !== 'user_input') {
    res.status(400).json({ error: 'Le dernier message doit provenir de l’utilisateur.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true;
    }
  });

  const sendEvent = (payload: Record<string, unknown>) => {
    if (!closed && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    }
  };

  // Emit an initial event immediately so proxies flush the SSE stream right away
  sendEvent({ type: 'start' });

  const keepAliveTimer = setInterval(() => {
    if (!closed && !res.writableEnded) {
      res.write(': keepalive\n\n');
    }
  }, 10_000);

  let timedOut = false;
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    sendEvent({
      type: 'error',
      message: 'Le délai d’attente de BLANCHARD AI a été dépassé. Veuillez réessayer.',
    });
    if (!res.writableEnded) {
      res.end();
    }
  }, 75_000);

  try {
    const stream = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      input:
        inputSteps.length === 1
          ? inputSteps[0].content[0].text
          : inputSteps,
      system_instruction: buildSystemInstruction(language),
      stream: true,
      store: false,
    });

    let emittedAny = false;
    for await (const event of stream) {
      if (closed || timedOut) break;
      if (
        event.event_type === 'step.delta' &&
        event.delta &&
        event.delta.type === 'text' &&
        typeof event.delta.text === 'string' &&
        event.delta.text.length > 0
      ) {
        emittedAny = true;
        sendEvent({ type: 'delta', text: event.delta.text });
      }
    }

    if (!closed && !timedOut) {
      if (!emittedAny) {
        sendEvent({
          type: 'error',
          message: 'Aucune réponse n’a été générée. Veuillez reformuler votre question.',
        });
      } else {
        sendEvent({ type: 'done' });
      }
    }
  } catch (error) {
    console.error('Gemini chat error:', error instanceof Error ? error.message : String(error));
    if (!closed && !timedOut) {
      const mapped = mapGeminiError(error);
      sendEvent({ type: 'error', message: mapped.message });
    }
  } finally {
    clearInterval(keepAliveTimer);
    clearTimeout(timeoutTimer);
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// -------------------------------------------------------------
// POST /api/transcribe — Voice input to text (FR / LN / KG)
// -------------------------------------------------------------
app.post('/api/transcribe', async (req: Request, res: Response) => {
  if (!ensureApiKey(res)) return;

  const ip = getClientIp(req);
  if (!checkRateLimit(`transcribe:${ip}`, 25)) {
    res.status(429).json({ error: 'Trop de transcriptions vocales. Patientez une minute.' });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Requête audio invalide.' });
    return;
  }

  const audioBase64 = body.audio;
  const rawMime = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim().toLowerCase() : 'audio/webm';
  const rawLang = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : 'auto';

  if (typeof audioBase64 !== 'string' || audioBase64.length === 0) {
    res.status(400).json({ error: 'Aucun audio détecté.' });
    return;
  }
  if (audioBase64.length > 6_000_000) {
    res.status(400).json({ error: 'L’enregistrement vocal est trop volumineux (max ~45 secondes).' });
    return;
  }
  if (!ALLOWED_AUDIO_MIMES.has(rawMime)) {
    res.status(400).json({ error: 'Format audio non pris en charge.' });
    return;
  }

  const langHint =
    language === 'fr'
      ? 'La langue parlée est principalement le français.'
      : language === 'ln'
        ? 'La langue parlée est principalement le lingala.'
        : language === 'kg'
          ? 'La langue parlée est principalement le kikongo (kituba / kikongo ya leta).'
          : 'La langue parlée peut être le français, le lingala ou le kikongo.';

  try {
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: audioBase64,
          mime_type: rawMime,
        },
        {
          type: 'text',
          text: `Transcris fidèlement cet audio mot pour mot, sans commentaire ni guillemets. ${langHint}`,
        },
      ],
      store: false,
    });

    const transcript = (interaction.output_text ?? '').trim();
    if (!transcript) {
      res.status(422).json({ error: 'Aucune parole distincte n’a été détectée. Réessayez plus près du micro.' });
      return;
    }

    res.json({ text: transcript });
  } catch (error) {
    console.error('Gemini transcribe error:', error instanceof Error ? error.message : String(error));
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// -------------------------------------------------------------
// POST /api/tts — Read assistant responses aloud (WAV audio)
// -------------------------------------------------------------
app.post('/api/tts', async (req: Request, res: Response) => {
  if (!ensureApiKey(res)) return;

  const ip = getClientIp(req);
  if (!checkRateLimit(`tts:${ip}`, 30)) {
    res.status(429).json({ error: 'Trop de lectures audio demandées. Patientez un instant.' });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Requête audio invalide.' });
    return;
  }

  const rawText = body.text;
  const rawVoice = typeof body.voice === 'string' ? body.voice : 'Kore';
  const voice = ALLOWED_VOICES.has(rawVoice) ? rawVoice : 'Kore';
  const rawLang = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : 'auto';

  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    res.status(400).json({ error: 'Aucun texte à lire.' });
    return;
  }

  const cleanText = stripMarkdownForSpeech(rawText).slice(0, 3200);
  if (!cleanText) {
    res.status(400).json({ error: 'Aucun texte lisible à haute voix.' });
    return;
  }

  const styleHint =
    language === 'ln'
      ? 'Warm, natural, clear voice reading Lingala accurately with steady pacing.'
      : language === 'kg'
        ? 'Warm, natural, clear voice reading Kikongo accurately with steady pacing.'
        : 'Warm, clear, articulate French assistant voice with natural pacing.';

  try {
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'text',
          text: cleanText,
          annotations: [
            {
              type: 'speech_metadata',
              style: styleHint,
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            ...(language === 'fr' ? { language: 'fr-FR' } : {}),
            voice,
          },
        ],
      },
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({ error: 'Impossible de générer la voix pour le moment.' });
      return;
    }

    res.json({
      audio: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    });
  } catch (error) {
    console.error('Gemini TTS error:', error instanceof Error ? error.message : String(error));
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// -------------------------------------------------------------
// POST /api/video/translate — Translate FR / LN / KG prompt to English
// with African scene / motion direction enrichment (free Gemini route)
// -------------------------------------------------------------
const ALLOWED_SETTINGS = new Set(['village', 'marche', 'ville', 'ecole', 'eglise', 'famille']);
const ALLOWED_GENRES = new Set(['dramatique', 'comique', 'romantique', 'educative']);
const ALLOWED_STYLES = new Set(['realistic', '3d']);

app.post('/api/video/translate', async (req: Request, res: Response) => {
  if (!ensureApiKey(res)) return;

  const ip = getClientIp(req);
  if (!checkRateLimit(`video_translate:${ip}`, 30)) {
    res.status(429).json({ error: 'Trop de traductions demandées. Patientez une minute.' });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Requête invalide.' });
    return;
  }

  const rawPrompt = body.prompt;
  const rawLang = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : 'auto';
  const rawAspect =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : '9:16';
  const rawMode = body.mode === 'image' ? 'image' : 'text';
  const rawStyle = typeof body.style === 'string' && ALLOWED_STYLES.has(body.style) ? body.style : '';
  const rawSetting = typeof body.setting === 'string' && ALLOWED_SETTINGS.has(body.setting) ? body.setting : '';
  const rawGenre = typeof body.genre === 'string' && ALLOWED_GENRES.has(body.genre) ? body.genre : '';
  const rawCharacters = typeof body.characters === 'string' ? body.characters.trim().slice(0, 400) : '';

  if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0) {
    res.status(400).json({ error: 'Décrivez d’abord la scène ou le mouvement à traduire.' });
    return;
  }
  if (rawPrompt.length > 2500) {
    res.status(400).json({ error: 'Description trop longue (maximum 2 500 caractères).' });
    return;
  }

  const langLabel =
    language === 'fr'
      ? 'français'
      : language === 'ln'
        ? 'lingala'
        : language === 'kg'
          ? 'kikongo (kituba / kikongo ya leta)'
          : 'français, lingala, kikongo ou anglais';

  const contextLines: string[] = [
    `Mode: ${rawMode === 'image' ? 'image-to-video (describe smooth, natural camera and subject motion from the uploaded photo)' : 'text-to-video (describe the full African scene, characters, lighting, and camera movement)'}`,
    `Aspect ratio: ${
      rawAspect === '9:16'
        ? 'vertical 9:16 (TikTok / Reels / YouTube Shorts)'
        : rawAspect === '1:1'
          ? 'square 1:1 composition (Instagram / Facebook feed)'
          : 'horizontal 16:9 widescreen'
    }`,
  ];
  if (rawStyle) {
    contextLines.push(
      `Visual style: ${rawStyle === '3d' ? 'polished modern 3D animated film style with expressive characters' : 'ultra-realistic cinematic live-action photography with natural skin tones and lighting'}`
    );
  }
  if (rawSetting) {
    contextLines.push(`African setting: ${rawSetting}`);
  }
  if (rawGenre) {
    contextLines.push(`Tone / genre: ${rawGenre}`);
  }
  if (rawCharacters) {
    contextLines.push(`Characters detail: ${rawCharacters}`);
  }

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-3.5-flash-lite',
      system_instruction: [
        'You are a professional cinematographer and multilingual translator specializing in French, Lingala, Kikongo, and English.',
        'Translate and refine the user’s description faithfully into a vivid, concise, high-impact English prompt ready to paste into free AI video generators (PixVerse, Kling AI, Hailuo AI, Luma Dream Machine).',
        'Honor African cultural authenticity (authentic faces, hairstyles, clothing such as wax/pagne, natural warm light, believable everyday Congolese/African environments) with deep respect.',
        'Avoid unnecessary buzzwords. Keep it clear (2 to 4 crisp sentences).',
        'Return ONLY the final English video prompt as plain text (no quotes, no preamble, no explanations).',
      ].join('\n'),
      input: [
        `Source language: ${langLabel}`,
        ...contextLines,
        `User description:\n${rawPrompt.trim()}`,
      ].join('\n'),
      store: false,
    });

    const englishPrompt = (interaction.output_text ?? '').trim();
    if (!englishPrompt) {
      res.status(502).json({ error: 'La traduction automatique a retourné un résultat vide.' });
      return;
    }

    res.json({
      englishPrompt,
      sourceLanguage: language,
    });
  } catch (error) {
    console.error('Video translate error:', error instanceof Error ? error.message : String(error));
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// -------------------------------------------------------------
// GET /api/video/status — Honest connection status for free video engine
// -------------------------------------------------------------
app.get('/api/video/status', (_req: Request, res: Response) => {
  res.json({
    connected: false,
    provider: null,
    message: 'Service vidéo non connecté',
  });
});

// -------------------------------------------------------------
// POST /api/video/generate — Validates request, never fakes video output
// -------------------------------------------------------------
app.post('/api/video/generate', (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`video_generate:${ip}`, 20)) {
    res.status(429).json({ error: 'Trop de tentatives. Patientez une minute.' });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Requête invalide.' });
    return;
  }

  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const hasPhoto = Boolean(body.hasPhoto);
  if (!rawPrompt && !hasPhoto) {
    res.status(400).json({ error: 'Veuillez décrire la vidéo ou importer une photo.' });
    return;
  }
  if (rawPrompt.length > 2500) {
    res.status(400).json({ error: 'Description trop longue (maximum 2 500 caractères).' });
    return;
  }

  const aspectRatio =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : '9:16';

  res.status(503).json({
    connected: false,
    code: 'VIDEO_SERVICE_NOT_CONNECTED',
    aspectRatio,
    error: 'Service vidéo non connecté',
    detail:
      'Aucun moteur de génération vidéo IA gratuit n’est actuellement connecté à l’API serveur (sans carte bancaire). Aucune vidéo n’est simulée. Vous pouvez utiliser les moteurs externes gratuits ci-dessous ou le Montage gratuit.',
  });
});

// Unknown API routes return JSON 404
app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'Endpoint API introuvable.' });
});

async function startServer() {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`BLANCHARD AI server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
