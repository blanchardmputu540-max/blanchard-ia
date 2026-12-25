import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import {
  ALLOWED_AUDIO_MIMES,
  ALLOWED_GENRES,
  ALLOWED_IMAGE_MIMES,
  ALLOWED_LANGUAGES,
  ALLOWED_SETTINGS,
  ALLOWED_STYLES,
  ALLOWED_VOICES,
  TEXT_MODEL,
  TRANSCRIBE_MODEL,
  TTS_MODEL,
  buildDiagnosticStatus,
  cleanApiKey,
  createGeminiClients,
  detectAspectRatio,
  executeBrainTurn,
  fetchPollinationsImage,
  isPlaceholderKey,
  translateImagePromptToEnglish,
} from './shared/aiBrain.ts';
import { enhancePhotoWithCodeFormer } from './shared/photoEnhance.ts';
import { getBudgetStatus } from './shared/budgetGuard.ts';
import {
  editOpenAiImage,
  generateOpenAiImage,
  normalizeOpenAiQuality,
  normalizeOpenAiSize,
} from './shared/openaiProvider.ts';
import { generateFreeAiVideo } from './shared/freeVideo.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Shared server-side Gemini clients (API key never leaves the server)
const { ai, audioAi } = createGeminiClients(cleanApiKey(process.env.GEMINI_API_KEY));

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
    message: 'Une erreur est survenue lors de la communication avec BLANCH IA. Veuillez réessayer.',
  };
}

function ensureApiKey(res: Response): boolean {
  const key = cleanApiKey(process.env.GEMINI_API_KEY);
  if (!key || isPlaceholderKey(key)) {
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

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'microphone=(self)');
  next();
});

app.use(express.json({ limit: '8mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  const key = cleanApiKey(process.env.GEMINI_API_KEY);
  res.json({ ok: true, configured: Boolean(key) && !isPlaceholderKey(key) });
});

app.get('/api/diagnostics', (_req: Request, res: Response) => {
  res.json(buildDiagnosticStatus(process.env));
});

app.get('/api/budget', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(getBudgetStatus(process.env));
});

// -------------------------------------------------------------
// POST /api/chat — Unified multimodal ChatGPT-style brain (SSE)
// Uses Gemini native Function Calling to route image, edit, video,
// music, translation, writing, vision, and FR/LN/KG chat automatically.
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
  type ContentPart =
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mime_type: string }
    | { type: 'document'; data: string; mime_type: string };
  const inputSteps: Array<
    | { type: 'user_input'; content: ContentPart[] }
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

  if (inputSteps[inputSteps.length - 1].type !== 'user_input') {
    res.status(400).json({ error: 'Le dernier message doit provenir de l’utilisateur.' });
    return;
  }

  const lastStep = inputSteps[inputSteps.length - 1];
  const lastParts: ContentPart[] = lastStep.type === 'user_input' ? lastStep.content : [];

  let hasImageAttachment = false;
  const rawAttachment = body.attachment;
  if (rawAttachment && typeof rawAttachment === 'object' && !Array.isArray(rawAttachment)) {
    const att = rawAttachment as Record<string, unknown>;
    if (att.kind === 'image') {
      const mimeType = typeof att.mimeType === 'string' ? att.mimeType.split(';')[0].trim().toLowerCase() : '';
      const dataBase64 = typeof att.dataBase64 === 'string' ? att.dataBase64.trim() : '';
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        res.status(400).json({ error: 'Format d’image non pris en charge (utilisez JPG, PNG ou WebP).' });
        return;
      }
      if (!dataBase64 || dataBase64.length > 6_000_000) {
        res.status(400).json({ error: 'Image trop volumineuse (maximum ~4 Mo).' });
        return;
      }
      hasImageAttachment = true;
      lastStep.content = [
        { type: 'image', data: dataBase64, mime_type: mimeType },
        ...lastParts,
      ];
    } else if (att.kind === 'pdf') {
      const dataBase64 = typeof att.dataBase64 === 'string' ? att.dataBase64.trim() : '';
      if (!dataBase64 || dataBase64.length > 5_800_000) {
        res.status(400).json({ error: 'Document PDF trop volumineux (maximum 4 Mo).' });
        return;
      }
      lastStep.content = [
        { type: 'document', data: dataBase64, mime_type: 'application/pdf' },
        ...lastParts,
      ];
    } else if (att.kind === 'file') {
      const fileName = typeof att.name === 'string' ? att.name.slice(0, 120) : 'fichier.txt';
      const fileText = typeof att.textContent === 'string' ? att.textContent.slice(0, 24_000) : '';
      if (fileText.trim()) {
        const firstText = lastParts.find(
          (c): c is { type: 'text'; text: string } => c.type === 'text'
        );
        if (firstText) {
          firstText.text = `${firstText.text}\n\n[Contenu du fichier joint « ${fileName} »]\n${fileText}`;
        }
      }
    }
  }

  const finalParts: ContentPart[] = lastStep.type === 'user_input' ? lastStep.content : [];
  const lastUserText =
    finalParts.find((c): c is { type: 'text'; text: string } => c.type === 'text')?.text ?? '';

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
      message: 'Le délai d’attente de BLANCH IA a été dépassé. Veuillez réessayer.',
    });
    if (!res.writableEnded) {
      res.end();
    }
  }, 75_000);

  try {
    const hasBinaryAttachment =
      hasImageAttachment ||
      (lastStep.type === 'user_input' && lastStep.content.some((c) => c.type === 'document'));
    const requestInput =
      inputSteps.length === 1 && !hasBinaryAttachment
        ? (inputSteps[0].content[0] as { type: 'text'; text: string }).text
        : inputSteps.length === 1 && hasBinaryAttachment
          ? inputSteps[0].content
          : inputSteps;

    const { emittedAny } = await executeBrainTurn({
      ai,
      requestInput,
      lastUserText,
      language,
      hasImageAttachment,
      isAborted: () => closed || timedOut,
      sendEvent,
    });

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
      model: TRANSCRIBE_MODEL,
      input: [
        { type: 'audio', data: audioBase64, mime_type: rawMime },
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
      model: TTS_MODEL,
      input: [
        {
          type: 'text',
          text: cleanText,
          annotations: [{ type: 'speech_metadata', style: styleHint }],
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
// -------------------------------------------------------------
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
  if (rawSetting) contextLines.push(`African setting: ${rawSetting}`);
  if (rawGenre) contextLines.push(`Tone / genre: ${rawGenre}`);
  if (rawCharacters) contextLines.push(`Characters detail: ${rawCharacters}`);

  try {
    const interaction = await ai.interactions.create({
      model: TEXT_MODEL,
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

    res.json({ englishPrompt, sourceLanguage: language });
  } catch (error) {
    console.error('Video translate error:', error instanceof Error ? error.message : String(error));
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// -------------------------------------------------------------
// GET /api/video/status & POST /api/video/generate (honest status)
// -------------------------------------------------------------
app.get('/api/video/status', (_req: Request, res: Response) => {
  res.json({
    connected: false,
    provider: null,
    message: 'Service vidéo non connecté',
  });
});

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
      'Aucun moteur de génération vidéo IA gratuit n’est actuellement connecté à l’API serveur (sans carte bancaire). Aucune vidéo n’est simulée.',
  });
});

// -------------------------------------------------------------
// POST /api/image/generate — Direct real image generation (Pollinations sana)
// -------------------------------------------------------------
app.post('/api/image/generate', async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`image_gen:${ip}`, 15)) {
    res.status(429).json({
      errorCode: 'RATE_LIMIT',
      error: 'Trop de demandes d’images. Patientez une minute.',
    });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: 'Requête invalide.' });
    return;
  }

  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const suppliedEnglish = typeof body.promptEnglish === 'string' ? body.promptEnglish.trim() : '';
  if (!rawPrompt && !suppliedEnglish) {
    res.status(400).json({ error: 'Veuillez décrire l’image à créer.' });
    return;
  }
  if (rawPrompt.length > 2500 || suppliedEnglish.length > 1000) {
    res.status(400).json({ error: 'Description trop longue.' });
    return;
  }

  const aspectRatio: '9:16' | '16:9' | '1:1' =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : detectAspectRatio(rawPrompt, '1:1');

  const promptEnglish = suppliedEnglish || (await translateImagePromptToEnglish(rawPrompt));
  const gen = await fetchPollinationsImage(promptEnglish, aspectRatio);

  if (!gen.ok || !gen.base64) {
    res.status(gen.errorCode === 'FREE_LIMIT' ? 429 : 502).json({
      ok: false,
      errorCode: gen.errorCode,
      error: gen.error || 'Échec de la génération d’image.',
      retryAfterSec: gen.retryAfterSec,
      promptEnglish,
      directUrl: gen.directUrl,
    });
    return;
  }

  res.json({
    ok: true,
    imageUrl: `data:${gen.mimeType || 'image/jpeg'};base64,${gen.base64}`,
    mimeType: gen.mimeType || 'image/jpeg',
    width: gen.width,
    height: gen.height,
    bytes: gen.bytes,
    qualityTier: gen.qualityTier,
    qualityLabel: gen.qualityLabel,
    qualityNote: gen.qualityNote,
    promptEnglish,
    provider: gen.provider || 'Pollinations',
    aspectRatio,
    directUrl: gen.directUrl,
  });
});

// -------------------------------------------------------------
// POST /api/photo/enhance — Free HD Photo Enhancement (CodeFormer)
// Official Remini API is discontinued — returns raw binary image
// with real verified metadata headers (no base64 response bloat).
// -------------------------------------------------------------
app.post('/api/photo/enhance', async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`photo_enhance:${ip}`, 10)) {
    res.status(429).json({
      ok: false,
      errorCode: 'RATE_LIMIT',
      error: 'Trop de demandes d’amélioration photo. Patientez une minute.',
    });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, errorCode: 'INVALID_IMAGE', error: 'Requête invalide.' });
    return;
  }

  let rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  let mimeType = typeof body.mimeType === 'string' ? body.mimeType.trim() : '';
  if (rawBase64.startsWith('data:')) {
    const match = rawBase64.match(/^data:([^;]+);base64,(.*)$/s);
    if (match) {
      if (!mimeType) mimeType = match[1];
      rawBase64 = match[2].trim();
    }
  }
  if (!mimeType) mimeType = 'image/jpeg';

  if (!rawBase64 || rawBase64.length > 8_200_000) {
    res.status(400).json({
      ok: false,
      errorCode: rawBase64 ? 'IMAGE_TOO_LARGE' : 'INVALID_IMAGE',
      error: rawBase64
        ? 'Image trop volumineuse (maximum 6 Mo pour l’amélioration HD).'
        : 'Aucune image fournie.',
    });
    return;
  }

  const buffer = Buffer.from(rawBase64, 'base64');
  const result = await enhancePhotoWithCodeFormer({
    imageBytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    mimeType,
    fileName: typeof body.fileName === 'string' ? body.fileName : undefined,
    fidelity: typeof body.fidelity === 'number' ? body.fidelity : undefined,
    upscale: body.upscale === 1 ? 1 : 2,
    faceAlign: typeof body.faceAlign === 'boolean' ? body.faceAlign : true,
    backgroundEnhance: typeof body.backgroundEnhance === 'boolean' ? body.backgroundEnhance : true,
    faceUpsample: typeof body.faceUpsample === 'boolean' ? body.faceUpsample : true,
    timeoutMs: 60_000,
  });

  if (!result.ok) {
    const status =
      result.errorCode === 'INVALID_IMAGE' || result.errorCode === 'IMAGE_TOO_LARGE'
        ? 400
        : result.errorCode === 'QUOTA_LIMIT'
          ? 429
          : result.errorCode === 'TIMEOUT'
            ? 504
            : 502;
    res.status(status).json({
      ok: false,
      errorCode: result.errorCode,
      error: result.error,
    });
    return;
  }

  res.setHeader('Content-Type', result.mimeType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Image-Width', String(result.width));
  res.setHeader('X-Image-Height', String(result.height));
  res.setHeader('X-Source-Width', String(result.sourceWidth));
  res.setHeader('X-Source-Height', String(result.sourceHeight));
  res.setHeader('X-Quality-Tier', result.qualityTier);
  res.setHeader('X-Quality-Label', encodeURIComponent(result.qualityLabel));
  res.setHeader('X-Provider', encodeURIComponent(result.provider));
  res.setHeader('X-Fidelity', String(result.fidelity));
  res.setHeader('X-Upscale-Used', String(result.upscaleUsed));
  if (result.upscaleNote) {
    res.setHeader('X-Upscale-Note', encodeURIComponent(result.upscaleNote));
  }
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Image-Width, X-Image-Height, X-Source-Width, X-Source-Height, X-Quality-Tier, X-Quality-Label, X-Provider, X-Fidelity, X-Upscale-Used, X-Upscale-Note'
  );
  res.send(Buffer.from(result.buffer));
});

// -------------------------------------------------------------
// POST /api/openai/image/generate — Official GPT Image 2.6 (LOCKED $0)
// -------------------------------------------------------------
app.post('/api/openai/image/generate', async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`openai_img:${ip}`, 10)) {
    res.status(429).json({
      ok: false,
      errorCode: 'RATE_LIMIT',
      error: 'Trop de requêtes. Patientez une minute.',
    });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, errorCode: 'INVALID_REQUEST', error: 'Requête invalide.' });
    return;
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (prompt.length < 3 || prompt.length > 3200) {
    res.status(400).json({
      ok: false,
      errorCode: 'INVALID_PROMPT',
      error: 'Décrivez l’image souhaitée (entre 3 et 3 200 caractères).',
    });
    return;
  }

  const variant = body.variant === 'flare' ? 'flare' : 'sunburst';
  const quality = normalizeOpenAiQuality(body.quality);
  const size = normalizeOpenAiSize(body.size);
  const confirmPaid = body.confirmPaid === true;

  const result = await generateOpenAiImage({
    prompt,
    variant,
    quality,
    size,
    confirmPaid,
  });

  res.setHeader('Cache-Control', 'no-store');
  res.status(result.httpStatus).json(result);
});

// -------------------------------------------------------------
// POST /api/openai/image/edit — Official GPT Image 2.6 Edit (LOCKED $0)
// -------------------------------------------------------------
app.post('/api/openai/image/edit', async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`openai_edit:${ip}`, 8)) {
    res.status(429).json({
      ok: false,
      errorCode: 'RATE_LIMIT',
      error: 'Trop de requêtes de retouche. Patientez une minute.',
    });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, errorCode: 'INVALID_REQUEST', error: 'Requête invalide.' });
    return;
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (prompt.length < 3 || prompt.length > 3200) {
    res.status(400).json({
      ok: false,
      errorCode: 'INVALID_PROMPT',
      error: 'Décrivez la retouche souhaitée (entre 3 et 3 200 caractères).',
    });
    return;
  }

  let rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  let mimeType = typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim().toLowerCase() : '';
  if (rawBase64.startsWith('data:')) {
    const match = rawBase64.match(/^data:([^;]+);base64,(.*)$/s);
    if (match) {
      if (!mimeType) mimeType = match[1].toLowerCase();
      rawBase64 = match[2].trim();
    }
  }
  if (!mimeType) mimeType = 'image/jpeg';
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    res.status(400).json({
      ok: false,
      errorCode: 'INVALID_IMAGE',
      error: 'Format d’image non pris en charge (utilisez JPG, PNG ou WebP).',
    });
    return;
  }
  if (!rawBase64 || rawBase64.length > 8_200_000) {
    res.status(400).json({
      ok: false,
      errorCode: rawBase64 ? 'IMAGE_TOO_LARGE' : 'INVALID_IMAGE',
      error: rawBase64 ? 'Image trop volumineuse (maximum 6 Mo).' : 'Aucune image fournie.',
    });
    return;
  }

  const buffer = Buffer.from(rawBase64, 'base64');
  const variant = body.variant === 'flare' ? 'flare' : 'sunburst';
  const quality = normalizeOpenAiQuality(body.quality);
  const size = normalizeOpenAiSize(body.size);
  const confirmPaid = body.confirmPaid === true;

  const result = await editOpenAiImage({
    imageBytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
    mimeType,
    fileName: typeof body.fileName === 'string' ? body.fileName.slice(0, 80) : undefined,
    prompt,
    variant,
    quality,
    size,
    confirmPaid,
  });

  res.setHeader('Cache-Control', 'no-store');
  res.status(result.httpStatus).json(result);
});

// -------------------------------------------------------------
// POST /api/video/generate-free — Real AI MP4 (LTX-Video ZeroGPU)
// -------------------------------------------------------------
app.post('/api/video/generate-free', async (req: Request, res: Response) => {
  const ip = getClientIp(req);
  if (!checkRateLimit(`video_free:${ip}`, 6)) {
    res.status(429).json({
      ok: false,
      errorCode: 'RATE_LIMIT',
      error: 'Trop de demandes vidéo. Patientez une minute.',
    });
    return;
  }

  const body = req.body;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ ok: false, errorCode: 'INVALID_PROMPT', error: 'Requête invalide.' });
    return;
  }

  const suppliedEnglish = typeof body.promptEnglish === 'string' ? body.promptEnglish.trim() : '';
  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!suppliedEnglish && !rawPrompt) {
    res.status(400).json({
      ok: false,
      errorCode: 'INVALID_PROMPT',
      error: 'Décrivez la scène vidéo à générer.',
    });
    return;
  }
  if (suppliedEnglish.length > 1000 || rawPrompt.length > 2500) {
    res.status(400).json({
      ok: false,
      errorCode: 'INVALID_PROMPT',
      error: 'Description vidéo trop longue.',
    });
    return;
  }

  const aspectRatio: '9:16' | '16:9' | '1:1' =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : detectAspectRatio(rawPrompt || suppliedEnglish, '16:9');

  const promptEnglish = suppliedEnglish || (await translateImagePromptToEnglish(rawPrompt));
  const result = await generateFreeAiVideo({
    promptEnglish,
    aspectRatio,
    timeoutMs: 65_000,
  });

  if (!result.ok) {
    const status =
      result.errorCode === 'INVALID_PROMPT'
        ? 400
        : result.errorCode === 'QUOTA_LIMIT'
          ? 429
          : result.errorCode === 'TIMEOUT'
            ? 504
            : 502;
    res.status(status).json({
      ok: false,
      errorCode: result.errorCode,
      error: result.error,
    });
    return;
  }

  res.setHeader('Content-Type', result.mimeType);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Video-Width', String(result.width));
  res.setHeader('X-Video-Height', String(result.height));
  res.setHeader('X-Video-Duration', String(result.durationSec));
  res.setHeader('X-Provider', encodeURIComponent(result.provider));
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-Video-Width, X-Video-Height, X-Video-Duration, X-Provider'
  );
  res.send(Buffer.from(result.buffer));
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
