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
} from '../../shared/aiBrain.ts';
import { enhancePhotoWithCodeFormer } from '../../shared/photoEnhance.ts';
import { getBudgetStatus } from '../../shared/budgetGuard.ts';
import {
  editOpenAiImage,
  generateOpenAiImage,
  normalizeOpenAiQuality,
  normalizeOpenAiSize,
} from '../../shared/openaiProvider.ts';
import { generateFreeAiVideo } from '../../shared/freeVideo.ts';

/**
 * Fonction Netlify v2 (Web Standard Request/Response) pour BLANCHARD AI.
 * Partage exactement le même cerveau multimodal à outils (Function Calling)
 * que server.ts via shared/aiBrain.ts.
 */

export const config = {
  path: '/api/*',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self)',
};

const rateBuckets = new Map<string, number[]>();
const RATE_WINDOW_MS = 60_000;

function checkRateLimit(key: string, maxRequests: number): boolean {
  const now = Date.now();
  const timestamps = (rateBuckets.get(key) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (timestamps.length >= maxRequests) {
    rateBuckets.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  rateBuckets.set(key, timestamps);
  return true;
}

function getClientIp(req: Request): string {
  const netlifyIp = req.headers.get('x-nf-client-connection-ip');
  if (netlifyIp) return netlifyIp.trim().slice(0, 64);
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim().slice(0, 64) || 'unknown';
  return 'unknown';
}

function jsonResponse(payload: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
    },
  });
}

function getApiKey(): string {
  return cleanApiKey(process.env.GEMINI_API_KEY);
}

function ensureApiKey(): Response | null {
  const key = getApiKey();
  if (!key) {
    return jsonResponse(
      {
        code: 'MISSING_API_KEY',
        error:
          'La clé GEMINI_API_KEY est absente. Ajoutez-la dans Netlify > Site configuration > Environment variables puis redéployez le site.',
      },
      503
    );
  }
  if (isPlaceholderKey(key)) {
    return jsonResponse(
      {
        code: 'PLACEHOLDER_API_KEY',
        error:
          'La variable GEMINI_API_KEY contient encore une valeur d’exemple. Remplacez-la par votre vraie clé Google Gemini dans Netlify puis redéployez.',
      },
      503
    );
  }
  return null;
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

interface ParsedUpstreamError {
  httpStatus: number;
  errorName: string;
  apiStatus: string;
  reason: string;
  upstreamMessage: string;
}

function extractGeminiErrorDetails(error: unknown): ParsedUpstreamError {
  const rec = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const errorName = typeof rec.name === 'string' ? rec.name : 'UnknownError';
  const httpStatus =
    typeof rec.status === 'number'
      ? rec.status
      : typeof rec.statusCode === 'number'
        ? rec.statusCode
        : 0;

  let apiStatus = '';
  let reason = '';
  let upstreamMessage = error instanceof Error ? error.message : String(error);

  const cause = rec.cause && typeof rec.cause === 'object' ? (rec.cause as Record<string, unknown>) : null;
  if (cause && typeof cause.code === 'string') {
    reason = cause.code;
  }

  const parseErrorObject = (parsed: unknown) => {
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
  };

  if (typeof rec.body === 'string' && rec.body.trim()) {
    try {
      parseErrorObject(JSON.parse(rec.body));
    } catch {
      // ignore non-JSON body
    }
  } else if (rec.body && typeof rec.body === 'object') {
    parseErrorObject(rec.body);
  } else if (rec.error && typeof rec.error === 'object') {
    parseErrorObject(rec.error);
  }

  return {
    httpStatus,
    errorName,
    apiStatus,
    reason,
    upstreamMessage: sanitizeLogText(upstreamMessage),
  };
}

function mapGeminiError(
  error: unknown,
  route: string
): { status: number; code: string; message: string } {
  const details = extractGeminiErrorDetails(error);
  const combined = `${details.errorName} ${details.apiStatus} ${details.reason} ${details.upstreamMessage}`.toLowerCase();

  console.error(
    `[BLANCHARD AI][${route}]`,
    JSON.stringify({
      httpStatus: details.httpStatus,
      errorName: details.errorName,
      apiStatus: details.apiStatus,
      reason: details.reason,
      message: details.upstreamMessage,
    })
  );

  if (
    details.reason === 'API_KEY_INVALID' ||
    details.reason === 'API_KEY_HTTP_REFERRER_BLOCKED' ||
    details.reason === 'API_KEY_SERVICE_BLOCKED' ||
    details.apiStatus === 'UNAUTHENTICATED' ||
    details.apiStatus === 'PERMISSION_DENIED' ||
    details.httpStatus === 401 ||
    details.httpStatus === 403 ||
    combined.includes('api_key_invalid') ||
    combined.includes('api key not valid') ||
    combined.includes('permission_denied') ||
    combined.includes('unauthenticated')
  ) {
    return {
      status: 502,
      code: details.reason || 'API_KEY_INVALID',
      message:
        'La clé API Gemini configurée sur Netlify est invalide ou restreinte. Vérifiez GEMINI_API_KEY (sans guillemets ni espaces) dans Netlify puis redéployez.',
    };
  }

  if (
    details.httpStatus === 429 ||
    details.apiStatus === 'RESOURCE_EXHAUSTED' ||
    combined.includes('resource_exhausted') ||
    combined.includes('quota')
  ) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      message:
        'La limite temporaire de requêtes Gemini est atteinte. Patientez quelques instants avant de réessayer.',
    };
  }

  if (
    details.httpStatus === 404 ||
    details.apiStatus === 'NOT_FOUND' ||
    combined.includes('not_found') ||
    combined.includes('not found')
  ) {
    return {
      status: 502,
      code: 'MODEL_NOT_FOUND',
      message:
        'Le modèle ou le service Gemini demandé n’est pas disponible pour cette clé API.',
    };
  }

  if (
    details.httpStatus === 408 ||
    details.httpStatus === 504 ||
    combined.includes('fetch failed') ||
    combined.includes('etimedout') ||
    combined.includes('enotfound') ||
    combined.includes('aborted') ||
    combined.includes('timeout')
  ) {
    return {
      status: 504,
      code: 'NETWORK_ERROR',
      message:
        'La connexion entre Netlify et Gemini a expiré ou a été interrompue. Veuillez réessayer.',
    };
  }

  if (details.httpStatus === 400 || details.apiStatus === 'INVALID_ARGUMENT') {
    return {
      status: 400,
      code: details.reason || 'INVALID_ARGUMENT',
      message:
        'La requête envoyée au moteur IA n’a pas été acceptée. Reformulez votre question et réessayez.',
    };
  }

  if (details.httpStatus >= 500 || details.apiStatus === 'UNAVAILABLE' || details.apiStatus === 'INTERNAL') {
    return {
      status: 502,
      code: details.apiStatus || `UPSTREAM_${details.httpStatus || 500}`,
      message:
        'Le service Google Gemini est temporairement indisponible. Patientez un instant et réessayez.',
    };
  }

  return {
    status: 500,
    code: details.reason || details.errorName || 'UPSTREAM_ERROR',
    message: `Une erreur est survenue lors de la communication avec BLANCH IA (${details.reason || details.errorName}). Veuillez réessayer.`,
  };
}

async function readJsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const contentLength = Number(req.headers.get('content-length') || '0');
    if (contentLength > 8_500_000) return null;
    const rawText = await req.text();
    if (!rawText || rawText.length > 8_500_000) return null;
    const data: unknown = JSON.parse(rawText);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function handleChat(req: Request): Promise<Response> {
  const missingKey = ensureApiKey();
  if (missingKey) return missingKey;

  const ip = getClientIp(req);
  if (!checkRateLimit(`chat:${ip}`, 40)) {
    return jsonResponse({ error: 'Trop de messages envoyés. Patientez une minute.' }, 429);
  }

  const body = await readJsonBody(req);
  if (!body) {
    return jsonResponse({ error: 'Requête invalide.' }, 400);
  }

  const rawLanguage = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLanguage) ? rawLanguage : 'auto';
  const rawMessages = body.messages;

  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return jsonResponse({ error: 'Aucun message fourni.' }, 400);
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
      return jsonResponse({ error: 'Format de message invalide.' }, 400);
    }
    const rec = item as Record<string, unknown>;
    const role = rec.role;
    const content = rec.content;
    if (role !== 'user' && role !== 'assistant') {
      return jsonResponse({ error: 'Rôle de message non autorisé.' }, 400);
    }
    if (typeof content !== 'string' || content.trim().length === 0) {
      return jsonResponse({ error: 'Un message est vide.' }, 400);
    }
    if (content.length > 12_000) {
      return jsonResponse(
        { error: 'Le message est trop long (maximum 12 000 caractères).' },
        400
      );
    }
    const text = content.trim();
    if (role === 'user') {
      inputSteps.push({ type: 'user_input', content: [{ type: 'text', text }] });
    } else {
      inputSteps.push({ type: 'model_output', content: [{ type: 'text', text }] });
    }
  }

  if (inputSteps[inputSteps.length - 1].type !== 'user_input') {
    return jsonResponse({ error: 'Le dernier message doit provenir de l’utilisateur.' }, 400);
  }

  const lastStep = inputSteps[inputSteps.length - 1];
  const lastParts: ContentPart[] = lastStep.type === 'user_input' ? lastStep.content : [];

  let hasImageAttachment = false;
  const rawAttachment = body.attachment;
  if (rawAttachment && typeof rawAttachment === 'object' && !Array.isArray(rawAttachment)) {
    const att = rawAttachment as Record<string, unknown>;
    if (att.kind === 'image') {
      const mimeType =
        typeof att.mimeType === 'string'
          ? att.mimeType.split(';')[0].trim().toLowerCase()
          : '';
      const dataBase64 = typeof att.dataBase64 === 'string' ? att.dataBase64.trim() : '';
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        return jsonResponse(
          { error: 'Format d’image non pris en charge (utilisez JPG, PNG ou WebP).' },
          400
        );
      }
      if (!dataBase64 || dataBase64.length > 6_000_000) {
        return jsonResponse(
          { error: 'Image trop volumineuse (maximum ~4 Mo).' },
          400
        );
      }
      hasImageAttachment = true;
      lastStep.content = [
        { type: 'image', data: dataBase64, mime_type: mimeType },
        ...lastParts,
      ];
    } else if (att.kind === 'pdf') {
      const dataBase64 = typeof att.dataBase64 === 'string' ? att.dataBase64.trim() : '';
      if (!dataBase64 || dataBase64.length > 5_800_000) {
        return jsonResponse({ error: 'Document PDF trop volumineux (maximum 4 Mo).' }, 400);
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

  const { ai } = createGeminiClients(getApiKey());
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let streamClosed = false;
      const sendEvent = (payload: Record<string, unknown>) => {
        if (streamClosed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          streamClosed = true;
        }
      };

      sendEvent({ type: 'start' });

      const hasBinaryAttachment =
        hasImageAttachment ||
        (lastStep.type === 'user_input' && lastStep.content.some((c) => c.type === 'document'));
      const requestInput =
        inputSteps.length === 1 && !hasBinaryAttachment
          ? (inputSteps[0].content[0] as { type: 'text'; text: string }).text
          : inputSteps.length === 1 && hasBinaryAttachment
            ? inputSteps[0].content
            : inputSteps;

      try {
        const { emittedAny } = await executeBrainTurn({
          ai,
          requestInput,
          lastUserText,
          language,
          hasImageAttachment,
          isAborted: () => streamClosed,
          sendEvent,
        });

        if (!emittedAny) {
          sendEvent({
            type: 'error',
            code: 'EMPTY_RESPONSE',
            message: 'Aucune réponse n’a été générée. Veuillez reformuler votre question.',
          });
        } else {
          sendEvent({ type: 'done' });
        }
      } catch (err) {
        const mapped = mapGeminiError(err, 'chat');
        sendEvent({ type: 'error', code: mapped.code, message: mapped.message });
      } finally {
        try {
          controller.close();
        } catch {
          // Déjà fermé
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      ...SECURITY_HEADERS,
    },
  });
}

async function handleTranscribe(req: Request): Promise<Response> {
  const missingKey = ensureApiKey();
  if (missingKey) return missingKey;

  const ip = getClientIp(req);
  if (!checkRateLimit(`transcribe:${ip}`, 25)) {
    return jsonResponse(
      { error: 'Trop de transcriptions vocales. Patientez une minute.' },
      429
    );
  }

  const body = await readJsonBody(req);
  if (!body) return jsonResponse({ error: 'Requête audio invalide.' }, 400);

  const audioBase64 = body.audio;
  const rawMime =
    typeof body.mimeType === 'string'
      ? body.mimeType.split(';')[0].trim().toLowerCase()
      : 'audio/webm';
  const rawLang = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : 'auto';

  if (typeof audioBase64 !== 'string' || audioBase64.length === 0) {
    return jsonResponse({ error: 'Aucun audio détecté.' }, 400);
  }
  if (audioBase64.length > 6_000_000) {
    return jsonResponse(
      { error: 'L’enregistrement vocal est trop volumineux (max ~45 secondes).' },
      400
    );
  }
  if (!ALLOWED_AUDIO_MIMES.has(rawMime)) {
    return jsonResponse({ error: 'Format audio non pris en charge.' }, 400);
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
    const { audioAi } = createGeminiClients(getApiKey());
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
      return jsonResponse(
        { error: 'Aucune parole distincte n’a été détectée. Réessayez plus près du micro.' },
        422
      );
    }

    return jsonResponse({ text: transcript });
  } catch (error) {
    const mapped = mapGeminiError(error, 'transcribe');
    return jsonResponse({ code: mapped.code, error: mapped.message }, mapped.status);
  }
}

async function handleTts(req: Request): Promise<Response> {
  const missingKey = ensureApiKey();
  if (missingKey) return missingKey;

  const ip = getClientIp(req);
  if (!checkRateLimit(`tts:${ip}`, 30)) {
    return jsonResponse(
      { error: 'Trop de lectures audio demandées. Patientez un instant.' },
      429
    );
  }

  const body = await readJsonBody(req);
  if (!body) return jsonResponse({ error: 'Requête audio invalide.' }, 400);

  const rawText = body.text;
  const rawVoice = typeof body.voice === 'string' ? body.voice : 'Kore';
  const voice = ALLOWED_VOICES.has(rawVoice) ? rawVoice : 'Kore';
  const rawLang = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : 'auto';

  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return jsonResponse({ error: 'Aucun texte à lire.' }, 400);
  }

  const cleanText = stripMarkdownForSpeech(rawText).slice(0, 3200);
  if (!cleanText) {
    return jsonResponse({ error: 'Aucun texte lisible à haute voix.' }, 400);
  }

  const styleHint =
    language === 'ln'
      ? 'Warm, natural, clear voice reading Lingala accurately with steady pacing.'
      : language === 'kg'
        ? 'Warm, natural, clear voice reading Kikongo accurately with steady pacing.'
        : 'Warm, clear, articulate French assistant voice with natural pacing.';

  try {
    const { audioAi } = createGeminiClients(getApiKey());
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
      return jsonResponse({ error: 'Impossible de générer la voix pour le moment.' }, 502);
    }

    return jsonResponse({
      audio: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
    });
  } catch (error) {
    const mapped = mapGeminiError(error, 'tts');
    return jsonResponse({ code: mapped.code, error: mapped.message }, mapped.status);
  }
}

async function handleVideoTranslate(req: Request): Promise<Response> {
  const missingKey = ensureApiKey();
  if (missingKey) return missingKey;

  const ip = getClientIp(req);
  if (!checkRateLimit(`video_translate:${ip}`, 30)) {
    return jsonResponse(
      { error: 'Trop de traductions demandées. Patientez une minute.' },
      429
    );
  }

  const body = await readJsonBody(req);
  if (!body) return jsonResponse({ error: 'Requête invalide.' }, 400);

  const rawPrompt = body.prompt;
  const rawLang = typeof body.language === 'string' ? body.language : 'auto';
  const language = ALLOWED_LANGUAGES.has(rawLang) ? rawLang : 'auto';
  const rawAspect =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : '9:16';
  const rawMode = body.mode === 'image' ? 'image' : 'text';
  const rawStyle =
    typeof body.style === 'string' && ALLOWED_STYLES.has(body.style) ? body.style : '';
  const rawSetting =
    typeof body.setting === 'string' && ALLOWED_SETTINGS.has(body.setting) ? body.setting : '';
  const rawGenre =
    typeof body.genre === 'string' && ALLOWED_GENRES.has(body.genre) ? body.genre : '';
  const rawCharacters =
    typeof body.characters === 'string' ? body.characters.trim().slice(0, 400) : '';

  if (typeof rawPrompt !== 'string' || rawPrompt.trim().length === 0) {
    return jsonResponse({ error: 'Décrivez d’abord la scène ou le mouvement à traduire.' }, 400);
  }
  if (rawPrompt.length > 2500) {
    return jsonResponse({ error: 'Description trop longue (maximum 2 500 caractères).' }, 400);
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
    const { ai } = createGeminiClients(getApiKey());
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
      return jsonResponse({ error: 'La traduction automatique a retourné un résultat vide.' }, 502);
    }

    return jsonResponse({ englishPrompt, sourceLanguage: language });
  } catch (error) {
    const mapped = mapGeminiError(error, 'video/translate');
    return jsonResponse({ code: mapped.code, error: mapped.message }, mapped.status);
  }
}

async function handleVideoGenerate(req: Request): Promise<Response> {
  const ip = getClientIp(req);
  if (!checkRateLimit(`video_generate:${ip}`, 20)) {
    return jsonResponse({ error: 'Trop de tentatives. Patientez une minute.' }, 429);
  }

  const body = await readJsonBody(req);
  if (!body) return jsonResponse({ error: 'Requête invalide.' }, 400);

  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const hasPhoto = Boolean(body.hasPhoto);
  if (!rawPrompt && !hasPhoto) {
    return jsonResponse({ error: 'Veuillez décrire la vidéo ou importer une photo.' }, 400);
  }
  if (rawPrompt.length > 2500) {
    return jsonResponse({ error: 'Description trop longue (maximum 2 500 caractères).' }, 400);
  }

  const aspectRatio =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : '9:16';

  return jsonResponse(
    {
      connected: false,
      code: 'VIDEO_SERVICE_NOT_CONNECTED',
      aspectRatio,
      error: 'Service vidéo non connecté',
      detail:
        'Aucun moteur de génération vidéo IA gratuit n’est actuellement connecté à l’API serveur (sans carte bancaire). Aucune vidéo n’est simulée.',
    },
    503
  );
}

async function handleImageGenerate(req: Request): Promise<Response> {
  const ip = getClientIp(req);
  if (!checkRateLimit(`image_gen:${ip}`, 15)) {
    return jsonResponse(
      { errorCode: 'RATE_LIMIT', error: 'Trop de demandes d’images. Patientez une minute.' },
      429
    );
  }

  const body = await readJsonBody(req);
  if (!body) return jsonResponse({ error: 'Requête invalide.' }, 400);

  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const suppliedEnglish = typeof body.promptEnglish === 'string' ? body.promptEnglish.trim() : '';
  if (!rawPrompt && !suppliedEnglish) {
    return jsonResponse({ error: 'Veuillez décrire l’image à créer.' }, 400);
  }
  if (rawPrompt.length > 2500 || suppliedEnglish.length > 1000) {
    return jsonResponse({ error: 'Description trop longue.' }, 400);
  }

  const aspectRatio: '9:16' | '16:9' | '1:1' =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : detectAspectRatio(rawPrompt, '1:1');

  const promptEnglish = suppliedEnglish || (await translateImagePromptToEnglish(rawPrompt, getApiKey()));
  const gen = await fetchPollinationsImage(promptEnglish, aspectRatio, 24_000);

  if (!gen.ok || !gen.base64) {
    return jsonResponse(
      {
        ok: false,
        errorCode: gen.errorCode,
        error: gen.error || 'Échec de la génération d’image.',
        retryAfterSec: gen.retryAfterSec,
        promptEnglish,
        directUrl: gen.directUrl,
      },
      gen.errorCode === 'FREE_LIMIT' ? 429 : 502
    );
  }

  return jsonResponse({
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
}

async function handlePhotoEnhance(req: Request): Promise<Response> {
  const ip = getClientIp(req);
  if (!checkRateLimit(`photo_enhance:${ip}`, 10)) {
    return jsonResponse(
      {
        ok: false,
        errorCode: 'RATE_LIMIT',
        error: 'Trop de demandes d’amélioration photo. Patientez une minute.',
      },
      429
    );
  }

  const body = await readJsonBody(req);
  if (!body) {
    return jsonResponse({ ok: false, errorCode: 'INVALID_IMAGE', error: 'Requête invalide.' }, 400);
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
    return jsonResponse(
      {
        ok: false,
        errorCode: rawBase64 ? 'IMAGE_TOO_LARGE' : 'INVALID_IMAGE',
        error: rawBase64
          ? 'Image trop volumineuse (maximum 6 Mo pour l’amélioration HD).'
          : 'Aucune image fournie.',
      },
      400
    );
  }

  const buf = Buffer.from(rawBase64, 'base64');
  const result = await enhancePhotoWithCodeFormer({
    imageBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    mimeType,
    fileName: typeof body.fileName === 'string' ? body.fileName : undefined,
    fidelity: typeof body.fidelity === 'number' ? body.fidelity : undefined,
    upscale: body.upscale === 1 ? 1 : 2,
    faceAlign: typeof body.faceAlign === 'boolean' ? body.faceAlign : true,
    backgroundEnhance: typeof body.backgroundEnhance === 'boolean' ? body.backgroundEnhance : true,
    faceUpsample: typeof body.faceUpsample === 'boolean' ? body.faceUpsample : true,
    timeoutMs: 25_000,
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
    return jsonResponse(
      {
        ok: false,
        errorCode: result.errorCode,
        error: result.error,
      },
      status
    );
  }

  const outBytes = new Uint8Array(result.buffer.byteLength);
  outBytes.set(result.buffer);
  const headers: Record<string, string> = {
    'Content-Type': result.mimeType,
    'Cache-Control': 'no-store',
    'X-Image-Width': String(result.width),
    'X-Image-Height': String(result.height),
    'X-Source-Width': String(result.sourceWidth),
    'X-Source-Height': String(result.sourceHeight),
    'X-Quality-Tier': result.qualityTier,
    'X-Quality-Label': encodeURIComponent(result.qualityLabel),
    'X-Provider': encodeURIComponent(result.provider),
    'X-Fidelity': String(result.fidelity),
    'X-Upscale-Used': String(result.upscaleUsed),
    'Access-Control-Expose-Headers':
      'X-Image-Width, X-Image-Height, X-Source-Width, X-Source-Height, X-Quality-Tier, X-Quality-Label, X-Provider, X-Fidelity, X-Upscale-Used, X-Upscale-Note',
    ...SECURITY_HEADERS,
  };
  if (result.upscaleNote) {
    headers['X-Upscale-Note'] = encodeURIComponent(result.upscaleNote);
  }
  return new Response(outBytes, { status: 200, headers });
}

async function handleOpenAiImageGenerate(req: Request): Promise<Response> {
  const ip = getClientIp(req);
  if (!checkRateLimit(`openai_img:${ip}`, 10)) {
    return jsonResponse(
      { ok: false, errorCode: 'RATE_LIMIT', error: 'Trop de requêtes. Patientez une minute.' },
      429
    );
  }
  const body = await readJsonBody(req);
  if (!body) {
    return jsonResponse({ ok: false, errorCode: 'INVALID_REQUEST', error: 'Requête invalide.' }, 400);
  }
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (prompt.length < 3 || prompt.length > 3200) {
    return jsonResponse(
      {
        ok: false,
        errorCode: 'INVALID_PROMPT',
        error: 'Décrivez l’image souhaitée (entre 3 et 3 200 caractères).',
      },
      400
    );
  }
  const result = await generateOpenAiImage({
    prompt,
    variant: body.variant === 'flare' ? 'flare' : 'sunburst',
    quality: normalizeOpenAiQuality(body.quality),
    size: normalizeOpenAiSize(body.size),
    confirmPaid: body.confirmPaid === true,
  });
  return jsonResponse({ ...result }, result.httpStatus);
}

async function handleOpenAiImageEdit(req: Request): Promise<Response> {
  const ip = getClientIp(req);
  if (!checkRateLimit(`openai_edit:${ip}`, 8)) {
    return jsonResponse(
      { ok: false, errorCode: 'RATE_LIMIT', error: 'Trop de requêtes de retouche. Patientez une minute.' },
      429
    );
  }
  const body = await readJsonBody(req);
  if (!body) {
    return jsonResponse({ ok: false, errorCode: 'INVALID_REQUEST', error: 'Requête invalide.' }, 400);
  }
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (prompt.length < 3 || prompt.length > 3200) {
    return jsonResponse(
      {
        ok: false,
        errorCode: 'INVALID_PROMPT',
        error: 'Décrivez la retouche souhaitée (entre 3 et 3 200 caractères).',
      },
      400
    );
  }

  let rawBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  let mimeType =
    typeof body.mimeType === 'string' ? body.mimeType.split(';')[0].trim().toLowerCase() : '';
  if (rawBase64.startsWith('data:')) {
    const match = rawBase64.match(/^data:([^;]+);base64,(.*)$/s);
    if (match) {
      if (!mimeType) mimeType = match[1].toLowerCase();
      rawBase64 = match[2].trim();
    }
  }
  if (!mimeType) mimeType = 'image/jpeg';
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    return jsonResponse(
      {
        ok: false,
        errorCode: 'INVALID_IMAGE',
        error: 'Format d’image non pris en charge (utilisez JPG, PNG ou WebP).',
      },
      400
    );
  }
  if (!rawBase64 || rawBase64.length > 8_200_000) {
    return jsonResponse(
      {
        ok: false,
        errorCode: rawBase64 ? 'IMAGE_TOO_LARGE' : 'INVALID_IMAGE',
        error: rawBase64 ? 'Image trop volumineuse (maximum 6 Mo).' : 'Aucune image fournie.',
      },
      400
    );
  }

  const buf = Buffer.from(rawBase64, 'base64');
  const result = await editOpenAiImage({
    imageBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    mimeType,
    fileName: typeof body.fileName === 'string' ? body.fileName.slice(0, 80) : undefined,
    prompt,
    variant: body.variant === 'flare' ? 'flare' : 'sunburst',
    quality: normalizeOpenAiQuality(body.quality),
    size: normalizeOpenAiSize(body.size),
    confirmPaid: body.confirmPaid === true,
  });
  return jsonResponse({ ...result }, result.httpStatus);
}

async function handleVideoGenerateFree(req: Request): Promise<Response> {
  const ip = getClientIp(req);
  if (!checkRateLimit(`video_free:${ip}`, 6)) {
    return jsonResponse(
      { ok: false, errorCode: 'RATE_LIMIT', error: 'Trop de demandes vidéo. Patientez une minute.' },
      429
    );
  }
  const body = await readJsonBody(req);
  if (!body) {
    return jsonResponse({ ok: false, errorCode: 'INVALID_PROMPT', error: 'Requête invalide.' }, 400);
  }
  const suppliedEnglish = typeof body.promptEnglish === 'string' ? body.promptEnglish.trim() : '';
  const rawPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!suppliedEnglish && !rawPrompt) {
    return jsonResponse(
      { ok: false, errorCode: 'INVALID_PROMPT', error: 'Décrivez la scène vidéo à générer.' },
      400
    );
  }
  if (suppliedEnglish.length > 1000 || rawPrompt.length > 2500) {
    return jsonResponse({ ok: false, errorCode: 'INVALID_PROMPT', error: 'Description vidéo trop longue.' }, 400);
  }
  const aspectRatio: '9:16' | '16:9' | '1:1' =
    body.aspectRatio === '9:16' || body.aspectRatio === '16:9' || body.aspectRatio === '1:1'
      ? body.aspectRatio
      : detectAspectRatio(rawPrompt || suppliedEnglish, '16:9');
  const promptEnglish =
    suppliedEnglish || (await translateImagePromptToEnglish(rawPrompt, getApiKey()));
  const result = await generateFreeAiVideo({
    promptEnglish,
    aspectRatio,
    timeoutMs: 25_000,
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
    return jsonResponse({ ok: false, errorCode: result.errorCode, error: result.error }, status);
  }
  const outBytes = new Uint8Array(result.buffer.byteLength);
  outBytes.set(result.buffer);
  return new Response(outBytes, {
    status: 200,
    headers: {
      'Content-Type': result.mimeType,
      'Cache-Control': 'no-store',
      'X-Video-Width': String(result.width),
      'X-Video-Height': String(result.height),
      'X-Video-Duration': String(result.durationSec),
      'X-Provider': encodeURIComponent(result.provider),
      'Access-Control-Expose-Headers': 'X-Video-Width, X-Video-Height, X-Video-Duration, X-Provider',
      ...SECURITY_HEADERS,
    },
  });
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const rawPath = url.pathname.replace(/\/+$/, '') || '/';
  const pathname = rawPath.startsWith('/.netlify/functions/api')
    ? `/api${rawPath.slice('/.netlify/functions/api'.length)}` || '/'
    : rawPath;
  const method = req.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        Allow: 'GET, POST, OPTIONS',
        ...SECURITY_HEADERS,
      },
    });
  }

  if (pathname === '/api/health' && method === 'GET') {
    const key = getApiKey();
    return jsonResponse({
      ok: true,
      configured: Boolean(key) && !isPlaceholderKey(key),
      placeholder: Boolean(key) && isPlaceholderKey(key),
      runtime: 'netlify-functions-v2',
      apiVersion: 'v1beta',
    });
  }
  if (pathname === '/api/diagnostics' && method === 'GET') {
    return jsonResponse(buildDiagnosticStatus(process.env));
  }
  if (pathname === '/api/budget' && method === 'GET') {
    return jsonResponse({ ...getBudgetStatus(process.env) });
  }
  if (pathname === '/api/chat' && method === 'POST') {
    return handleChat(req);
  }
  if (pathname === '/api/transcribe' && method === 'POST') {
    return handleTranscribe(req);
  }
  if (pathname === '/api/tts' && method === 'POST') {
    return handleTts(req);
  }
  if (pathname === '/api/video/translate' && method === 'POST') {
    return handleVideoTranslate(req);
  }
  if (pathname === '/api/video/status' && method === 'GET') {
    return jsonResponse({
      connected: false,
      provider: null,
      message: 'Service vidéo non connecté',
    });
  }
  if (pathname === '/api/video/generate' && method === 'POST') {
    return handleVideoGenerate(req);
  }
  if (pathname === '/api/video/generate-free' && method === 'POST') {
    return handleVideoGenerateFree(req);
  }
  if (pathname === '/api/image/generate' && method === 'POST') {
    return handleImageGenerate(req);
  }
  if (pathname === '/api/openai/image/generate' && method === 'POST') {
    return handleOpenAiImageGenerate(req);
  }
  if (pathname === '/api/openai/image/edit' && method === 'POST') {
    return handleOpenAiImageEdit(req);
  }
  if (pathname === '/api/photo/enhance' && method === 'POST') {
    return handlePhotoEnhance(req);
  }

  return jsonResponse({ error: 'Endpoint API introuvable.' }, 404);
}
