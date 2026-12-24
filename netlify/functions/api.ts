import { GoogleGenAI } from '@google/genai';

/**
 * Fonction Netlify v2 (Web Standard Request/Response) pour BLANCHARD AI.
 * Reproduit fidèlement toutes les routes /api/* de server.ts avec streaming SSE,
 * validation stricte des entrées et conservation sécurisée de GEMINI_API_KEY côté serveur.
 */

export const config = {
  path: '/api/*',
};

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
const ALLOWED_SETTINGS = new Set(['village', 'marche', 'ville', 'ecole', 'eglise', 'famille']);
const ALLOWED_GENRES = new Set(['dramatique', 'comique', 'romantique', 'educative']);
const ALLOWED_STYLES = new Set(['realistic', '3d']);

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self)',
};

// Limiteur de débit léger en mémoire (par instance de fonction)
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
      ...SECURITY_HEADERS,
    },
  });
}

function getApiKey(): string {
  return process.env.GEMINI_API_KEY || '';
}

function createClients(apiKey: string) {
  const ai = new GoogleGenAI({ apiKey });
  const audioAi = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
  return { ai, audioAi };
}

function ensureApiKey(): Response | null {
  if (!getApiKey()) {
    return jsonResponse(
      {
        error:
          'Le service d’intelligence artificielle n’est pas encore configuré. Ajoutez GEMINI_API_KEY dans les variables d’environnement Netlify.',
      },
      503
    );
  }
  return null;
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
    'Tu es BLANCHARD AI, un assistant intelligent moderne, fiable, respectueux et chaleureux.',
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

function mapGeminiError(error: unknown): { status: number; message: string } {
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('403') ||
    lower.includes('api key')
  ) {
    return {
      status: 502,
      message:
        'La clé API Gemini configurée semble invalide ou absente. Vérifiez GEMINI_API_KEY dans les paramètres Netlify.',
    };
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('quota')) {
    return {
      status: 429,
      message:
        'La limite temporaire de requêtes est atteinte. Patientez quelques instants avant de réessayer.',
    };
  }
  return {
    status: 500,
    message: 'Une erreur est survenue lors de la communication avec BLANCHARD AI. Veuillez réessayer.',
  };
}

async function readJsonBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const contentLength = Number(req.headers.get('content-length') || '0');
    if (contentLength > 8_500_000) return null;
    const data: unknown = await req.json();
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
  const inputSteps: Array<
    | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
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

  const { ai } = createClients(getApiKey());
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const sendEvent = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // Flux fermé par le client
        }
      };

      sendEvent({ type: 'start' });

      try {
        const geminiStream = await ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          input: inputSteps.length === 1 ? inputSteps[0].content[0].text : inputSteps,
          system_instruction: buildSystemInstruction(language),
          stream: true,
          store: false,
        });

        let emittedAny = false;
        for await (const event of geminiStream) {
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

        if (!emittedAny) {
          sendEvent({
            type: 'error',
            message: 'Aucune réponse n’a été générée. Veuillez reformuler votre question.',
          });
        } else {
          sendEvent({ type: 'done' });
        }
      } catch (error) {
        console.error('Gemini chat error:', error instanceof Error ? error.message : String(error));
        const mapped = mapGeminiError(error);
        sendEvent({ type: 'error', message: mapped.message });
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
    const { audioAi } = createClients(getApiKey());
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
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
    console.error('Gemini transcribe error:', error instanceof Error ? error.message : String(error));
    const mapped = mapGeminiError(error);
    return jsonResponse({ error: mapped.message }, mapped.status);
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
    const { audioAi } = createClients(getApiKey());
    const interaction = await audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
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
    console.error('Gemini TTS error:', error instanceof Error ? error.message : String(error));
    const mapped = mapGeminiError(error);
    return jsonResponse({ error: mapped.message }, mapped.status);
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
    const { ai } = createClients(getApiKey());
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
      return jsonResponse({ error: 'La traduction automatique a retourné un résultat vide.' }, 502);
    }

    return jsonResponse({
      englishPrompt,
      sourceLanguage: language,
    });
  } catch (error) {
    console.error('Video translate error:', error instanceof Error ? error.message : String(error));
    const mapped = mapGeminiError(error);
    return jsonResponse({ error: mapped.message }, mapped.status);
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
        'Aucun moteur de génération vidéo IA gratuit n’est actuellement connecté à l’API serveur (sans carte bancaire). Aucune vidéo n’est simulée. Vous pouvez utiliser les moteurs externes gratuits ci-dessous ou le Montage gratuit.',
    },
    503
  );
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method.toUpperCase();

  if (pathname === '/api/health' && method === 'GET') {
    return jsonResponse({ ok: true, configured: Boolean(getApiKey()) });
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

  return jsonResponse({ error: 'Endpoint API introuvable.' }, 404);
}
