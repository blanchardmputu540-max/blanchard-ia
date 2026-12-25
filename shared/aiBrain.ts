import { GoogleGenAI } from '@google/genai';
import {
  buildPosterSvg,
  normalizePosterData,
  sanitizeSvgMarkup,
  svgToDataUrl,
  type PosterDesignData,
} from './svgDesign.ts';
import { inspectImageBytes, type ImageQualityTier } from './imageMeta.ts';
import { getBudgetStatus, isConfiguredSecret } from './budgetGuard.ts';

export const ALLOWED_LANGUAGES = new Set(['auto', 'fr', 'ln', 'kg']);
export const ALLOWED_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);
export const ALLOWED_AUDIO_MIMES = new Set([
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
export const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const ALLOWED_SETTINGS = new Set(['village', 'marche', 'ville', 'ecole', 'eglise', 'famille']);
export const ALLOWED_GENRES = new Set(['dramatique', 'comique', 'romantique', 'educative']);
export const ALLOWED_STYLES = new Set(['realistic', '3d']);

export const TEXT_MODEL = 'gemini-3.5-flash-lite';
export const TRANSCRIBE_MODEL = 'gemini-3.5-transcribe';
export const TTS_MODEL = 'gemini-3.8-flash-lite-tts';

export type DetectedIntent =
  | 'chat'
  | 'translation'
  | 'writing'
  | 'image'
  | 'image_edit'
  | 'logo'
  | 'poster'
  | 'social'
  | 'code'
  | 'music'
  | 'video';

export type VideoAspectRatio = '9:16' | '16:9' | '1:1';
export type PhotoFilter = 'none' | 'bw' | 'sepia' | 'warm';
export type AnimatorMotionPreset = 'zoom-in' | 'zoom-out' | 'pan-right' | 'fade';

export interface PhotoEditSettings {
  filter?: PhotoFilter;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  sharpness?: number;
  rotation?: number;
  cropRatio?: 'original' | VideoAspectRatio;
  caption?: string;
}

export interface InlineCardPayload {
  kind: 'video' | 'music' | 'image' | 'image_edit' | 'logo' | 'poster';
  status: 'unavailable' | 'local_tool' | 'generating' | 'ready' | 'error';
  title: string;
  message: string;
  aspectRatio?: VideoAspectRatio;
  showFreeVideoLinks?: boolean;
  showLocalPhotoEditor?: boolean;
  showPhotoEnhancer?: boolean;
  enhanceFidelity?: number;
  enhanceUpscale?: 1 | 2;
  showLocalVideoAnimator?: boolean;
  generatedImageUrl?: string;
  generatedImageMime?: string;
  imageWidth?: number;
  imageHeight?: number;
  imageBytes?: number;
  qualityTier?: ImageQualityTier;
  qualityLabel?: string;
  qualityNote?: string;
  promptEnglish?: string;
  provider?: string;
  errorCode?: string;
  retryAfterSec?: number;
  originalPrompt?: string;
  directUrl?: string;
  editSettings?: PhotoEditSettings;
  aiEditUnavailable?: boolean;
  svgMarkup?: string;
  svgDataUrl?: string;
  brandName?: string;
  posterData?: PosterDesignData;
  videoMotionPreset?: AnimatorMotionPreset;
  videoDurationSec?: number;
  videoOverlayText?: string;
}

export const INTENT_LABELS: Record<DetectedIntent, string> = {
  chat: 'Réponse',
  translation: 'Traduction',
  writing: 'Rédaction',
  image: 'Image générée',
  image_edit: 'Retouche photo',
  logo: 'Logo vectoriel',
  poster: 'Affiche & flyer',
  social: 'Contenu viral',
  code: 'Code & technique',
  music: 'Paroles & musique',
  video: 'Vidéo & montage',
};

export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export function detectAspectRatio(
  raw: string,
  defaultRatio: VideoAspectRatio = '1:1'
): VideoAspectRatio {
  const t = normalizeText(raw);
  if (
    t.includes('16:9') ||
    t.includes('16/9') ||
    t.includes('horizontal') ||
    t.includes('paysage') ||
    (t.includes('youtube') && !t.includes('short'))
  ) {
    return '16:9';
  }
  if (t.includes('1:1') || t.includes('1/1') || t.includes('carre') || t.includes('square')) {
    return '1:1';
  }
  if (
    t.includes('9:16') ||
    t.includes('9/16') ||
    t.includes('vertical') ||
    t.includes('portrait') ||
    t.includes('tiktok') ||
    t.includes('reels') ||
    t.includes('shorts')
  ) {
    return '9:16';
  }
  return defaultRatio;
}

/**
 * Fallback deterministic intent detector (used only if tool-calling fails or returns nothing).
 * The primary brain is Gemini native Function Calling via buildChatTools().
 */
export function detectIntentFallback(rawText: string, hasImage: boolean): DetectedIntent {
  const t = normalizeText(rawText);

  const wantsVideo =
    /\b(video|clip|film|animer|anime|animation|tiktok|reels?|shorts?|scene africaine)\b/.test(t) &&
    (/\b(cree|creer|genere|generer|fais|faire|monte|monter|anime|animer|produis|produire|prepare|preparer|veo|mp4|9:16|16:9|1:1|video|clip|sala|salela|tonga)\b/.test(t) || hasImage);
  if (wantsVideo) return 'video';

  if (!hasImage) {
    const hasImageNoun =
      /\b(image|photo|foto|photographie|illustration|dessin|affiche|logo|portrait|fond d'ecran|wallpaper|avatar|bandeau|visuel|tableau|kifwanisu|elilingi)\b/.test(t);
    const hasCreateVerb =
      /\b(cree|creer|genere|generer|dessine|dessiner|illustre|illustrer|fais|faire|imagine|produis|produire|montre|realise|realiser|peins|peindre|veux|donne|sala|salela|tonga|yema)\b/.test(t);
    if (hasImageNoun && hasCreateVerb) {
      return 'image';
    }
  }

  const wantsMusic =
    /\b(chanson|musique|nzembo|mziki|mp3|refrain|couplet|rumba|afrobeat|gospel|rap|melodie|yemba|paroles)\b/.test(t) &&
    /\b(cree|creer|ecris|ecrire|compose|composer|genere|generer|fais|faire|chante|chanter|sala|salela|paroles|chanson|musique|nzembo|mp3|audio)\b/.test(t);
  if (wantsMusic) return 'music';

  if (hasImage) {
    const wantsPhotoEdit =
      /\b(modifi|retouch|transform|change|filtre|noir et blanc|nb|sepia|recadr|crop|pivot|tourn|rotat|eclairc|luminos|assombr|contraste|ajoute.*texte|ecris sur|texte sur|bongisa|ameliore|edit|flout)\b/.test(t);
    return wantsPhotoEdit ? 'image_edit' : 'chat';
  }

  const wantsTranslation =
    /\b(traduis|traduire|traduction|translate|balola|en lingala|en kikongo|en francais|en anglais|na lingala|na kikongo)\b/.test(t);
  if (wantsTranslation) return 'translation';

  const wantsWriting =
    /\b(redige|rediger|ecris|ecrire|lettre|courrier|email|e-mail|discours|poeme|article|rapport|cv|resume|resumer|corrige|reformule|message professionnel|annonce)\b/.test(t);
  if (wantsWriting) return 'writing';

  return 'chat';
}

export function cleanApiKey(raw: string | undefined): string {
  return (raw || '').trim().replace(/^["']|["']$/g, '').trim();
}

export function isPlaceholderKey(key: string): boolean {
  if (!key) return true;
  const upper = key.toUpperCase();
  return (
    upper.startsWith('YOUR_') ||
    upper.startsWith('MY_') ||
    upper === 'UNDEFINED' ||
    upper === 'NULL' ||
    upper === 'REPLACE_ME'
  );
}

export function createGeminiClients(apiKey: string) {
  const ai = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return { ai, audioAi: ai };
}

export function getPollinationsDimensions(
  aspectRatio: VideoAspectRatio,
  hdTarget = true
): { width: number; height: number } {
  if (hdTarget) {
    if (aspectRatio === '9:16') return { width: 720, height: 1280 };
    if (aspectRatio === '16:9') return { width: 1280, height: 720 };
    return { width: 1024, height: 1024 };
  }
  if (aspectRatio === '9:16') return { width: 576, height: 1024 };
  if (aspectRatio === '16:9') return { width: 1024, height: 576 };
  return { width: 768, height: 768 };
}

export function buildPollinationsUrl(
  promptEnglish: string,
  aspectRatio: VideoAspectRatio,
  hdTarget = true
): string {
  const { width, height } = getPollinationsDimensions(aspectRatio, hdTarget);
  const safePrompt = promptEnglish.trim().slice(0, 680);
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(safePrompt)}?width=${width}&height=${height}&nologo=true&model=sana`;
}

function buildPollinationsGenHdUrl(
  promptEnglish: string,
  aspectRatio: VideoAspectRatio
): string {
  const width = aspectRatio === '9:16' ? 1080 : aspectRatio === '16:9' ? 1920 : 1024;
  const height = aspectRatio === '9:16' ? 1920 : aspectRatio === '16:9' ? 1080 : 1024;
  const safePrompt = promptEnglish.trim().slice(0, 750);
  return `https://gen.pollinations.ai/image/${encodeURIComponent(safePrompt)}?model=zimage&width=${width}&height=${height}&nologo=true`;
}

export async function translateImagePromptToEnglish(
  rawPrompt: string,
  geminiKey?: string
): Promise<string> {
  const cleaned = rawPrompt.trim();
  const key = cleanApiKey(geminiKey ?? process.env.GEMINI_API_KEY);
  if (!key || isPlaceholderKey(key)) return cleaned;
  try {
    const { ai } = createGeminiClients(key);
    const res = await ai.interactions.create({
      model: TEXT_MODEL,
      system_instruction:
        'You are a senior photography & visual prompt engineer. Translate and refine the user request (French, Lingala, Kikongo, or English) into ONE vivid, natural, razor-sharp English visual prompt (2 to 3 concise sentences). Emphasize natural lighting, crisp focus on eyes and facial features, realistic hands and proportions, authentic textures of fabrics and environments, balanced composition, and respectful authentic African people/culture when relevant. Avoid empty buzzwords like "8k masterwork". Remove command verbs like "crée une image de". Output ONLY the English prompt.',
      input: cleaned,
      store: false,
    });
    const out = (res.output_text ?? '').trim().replace(/^["']|["']$/g, '').trim();
    return out || cleaned;
  } catch {
    return cleaned;
  }
}

export interface ImageGenResult {
  ok: boolean;
  base64?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  bytes?: number;
  qualityTier?: ImageQualityTier;
  qualityLabel?: string;
  qualityNote?: string;
  provider?: string;
  errorCode?: string;
  error?: string;
  retryAfterSec?: number;
  directUrl: string;
}

async function fetchImageCandidate(
  url: string,
  headers: Record<string, string>,
  fallbackProvider: string,
  timeoutMs: number
): Promise<ImageGenResult> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const retryAfterHeader = Number(res.headers.get('retry-after') || '0');

    if (res.status === 402 || res.status === 429) {
      let parsedMsg = '';
      let parsedRetry =
        retryAfterHeader > 0 && Number.isFinite(retryAfterHeader) ? Math.ceil(retryAfterHeader) : 0;
      const errBody = await res.text().catch(() => '');
      try {
        const j = JSON.parse(errBody) as { error?: { code?: string; message?: string } };
        if (j.error?.message) parsedMsg = j.error.message;
        const m = parsedMsg.match(/after\s+(\d+)s/i);
        if (m && !parsedRetry) parsedRetry = Number(m[1]);
      } catch {
        // Non-JSON body
      }
      return {
        ok: false,
        errorCode: 'FREE_LIMIT',
        retryAfterSec: parsedRetry || 45,
        error: parsedRetry
          ? `Limite gratuite du moteur d’image Pollinations atteinte (1 image toutes les 45 s par réseau). Patientez ${parsedRetry} s ou essayez depuis votre appareil.`
          : 'Limite gratuite du moteur d’image Pollinations atteinte (1 image toutes les 45 s par réseau). Patientez un instant ou essayez depuis votre appareil.',
        directUrl: url,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        errorCode: `HTTP_${res.status}`,
        error: `Le moteur d’image a renvoyé une erreur (HTTP ${res.status}). Réessayez dans quelques secondes.`,
        directUrl: url,
      };
    }

    if (!contentType.startsWith('image/')) {
      return {
        ok: false,
        errorCode: 'INVALID_IMAGE_RESPONSE',
        error: 'Le moteur d’image n’a pas renvoyé un fichier image valide. Veuillez réessayer.',
        directUrl: url,
      };
    }

    const arrayBuffer = await res.arrayBuffer();
    if (arrayBuffer.byteLength < 4096) {
      return {
        ok: false,
        errorCode: 'EMPTY_IMAGE',
        error: 'Le fichier image reçu est vide ou de qualité insuffisante. Veuillez réessayer.',
        directUrl: url,
      };
    }

    const u8 = new Uint8Array(arrayBuffer);
    const mimeType = contentType.split(';')[0].trim() || 'image/jpeg';
    const info = inspectImageBytes(u8, mimeType);
    if (info && (info.width < 256 || info.height < 256)) {
      return {
        ok: false,
        errorCode: 'LOW_RESOLUTION',
        error: `Image reçue en trop faible résolution (${info.width}×${info.height} px). Nouvelle tentative recommandée.`,
        directUrl: url,
      };
    }

    const modelUsed = res.headers.get('x-model-used') || fallbackProvider;
    const providerLabel = modelUsed.startsWith('Pollinations') ? modelUsed : `Pollinations (${modelUsed})`;
    const isFreeCapped =
      !cleanApiKey(process.env.POLLINATIONS_API_KEY) &&
      info &&
      info.qualityTier === 'standard';
    const qualityNote = isFreeCapped
      ? `Résolution native réelle plafonnée à ${info.width}×${info.height} px (non HD) par le moteur gratuit Pollinations « sana », qui compresse en JPEG (~81) et ajoute un filigrane. BLANCH IA affiche et télécharge le fichier original sans redimensionnement ni compression supplémentaire.`
      : undefined;

    return {
      ok: true,
      base64: Buffer.from(arrayBuffer).toString('base64'),
      mimeType,
      width: info?.width,
      height: info?.height,
      bytes: arrayBuffer.byteLength,
      qualityTier: info?.qualityTier,
      qualityLabel: info?.qualityLabel,
      qualityNote,
      provider: providerLabel,
      directUrl: url,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('abort');
    return {
      ok: false,
      errorCode: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      error: isTimeout
        ? 'Le moteur d’image Pollinations a dépassé le délai d’attente. Veuillez réessayer.'
        : 'Impossible de joindre le moteur d’image Pollinations pour le moment. Réessayez.',
      directUrl: url,
    };
  }
}

export async function fetchPollinationsImage(
  promptEnglish: string,
  aspectRatio: VideoAspectRatio,
  timeoutMs = 28_000
): Promise<ImageGenResult> {
  const freeUrl = buildPollinationsUrl(promptEnglish, aspectRatio, true);
  const pollKey = cleanApiKey(process.env.POLLINATIONS_API_KEY);
  const baseHeaders: Record<string, string> = {
    Accept: 'image/jpeg, image/png, image/webp, image/*',
    'User-Agent': 'BLANCH-IA/1.0',
  };

  // If user configured an optional Pollinations API key, try HD Z-Image Turbo first.
  if (pollKey) {
    const hdUrl = buildPollinationsGenHdUrl(promptEnglish, aspectRatio);
    const hdResult = await fetchImageCandidate(
      hdUrl,
      { ...baseHeaders, Authorization: `Bearer ${pollKey}` },
      'z-image-turbo',
      timeoutMs
    );
    if (hdResult.ok) return hdResult;
  }

  // Free anonymous engine (Pollinations sana) with one short retry on transient 503/502/bad response.
  const freeHeaders = pollKey ? { ...baseHeaders, Authorization: `Bearer ${pollKey}` } : baseHeaders;
  let result = await fetchImageCandidate(freeUrl, freeHeaders, 'sana', timeoutMs);
  if (
    !result.ok &&
    (result.errorCode === 'HTTP_503' ||
      result.errorCode === 'HTTP_502' ||
      result.errorCode === 'EMPTY_IMAGE' ||
      result.errorCode === 'LOW_RESOLUTION')
  ) {
    await new Promise((r) => setTimeout(r, 1800));
    result = await fetchImageCandidate(freeUrl, freeHeaders, 'sana', timeoutMs);
  }
  return {
    ...result,
    directUrl: result.directUrl || freeUrl,
  };
}

export function normalizeAspectRatio(value: unknown, fallback: VideoAspectRatio = '1:1'): VideoAspectRatio {
  if (value === '9:16' || value === '16:9' || value === '1:1') return value;
  return fallback;
}

export function normalizePhotoEditSettings(args: Record<string, unknown>): PhotoEditSettings {
  const filter: PhotoFilter =
    args.filter === 'bw' || args.filter === 'sepia' || args.filter === 'warm' ? args.filter : 'none';
  const rawBrightness = typeof args.brightness === 'number' && Number.isFinite(args.brightness) ? args.brightness : 100;
  const rawContrast = typeof args.contrast === 'number' && Number.isFinite(args.contrast) ? args.contrast : 105;
  const rawSaturation = typeof args.saturation === 'number' && Number.isFinite(args.saturation) ? args.saturation : 100;
  const rawSharpness = typeof args.sharpness === 'number' && Number.isFinite(args.sharpness) ? args.sharpness : 0;
  const rawRotation = typeof args.rotation === 'number' && Number.isFinite(args.rotation) ? args.rotation : 0;
  const rotation = (((Math.round(rawRotation / 90) * 90) % 360) + 360) % 360;
  const cropRatio: 'original' | VideoAspectRatio =
    args.crop_ratio === '9:16' || args.crop_ratio === '16:9' || args.crop_ratio === '1:1'
      ? args.crop_ratio
      : 'original';
  const caption = typeof args.caption === 'string' ? args.caption.trim().slice(0, 80) : undefined;

  return {
    filter,
    brightness: Math.max(50, Math.min(160, Math.round(rawBrightness))),
    contrast: Math.max(60, Math.min(170, Math.round(rawContrast))),
    saturation: Math.max(50, Math.min(160, Math.round(rawSaturation))),
    sharpness: Math.max(0, Math.min(100, Math.round(rawSharpness))),
    rotation,
    cropRatio,
    ...(caption ? { caption } : {}),
  };
}

/**
 * Gemini native tool definitions giving BLANCH IA real ChatGPT-style multimodal routing
 * in French, Lingala, Kikongo, and English — including multi-turn follow-ups.
 */
export function buildChatTools(hasImageAttachment: boolean) {
  const tools: Array<Record<string, unknown>> = [
    {
      type: 'function',
      name: 'generate_image',
      description:
        'Generate a REAL AI image file using the connected Pollinations engine and display it directly inside the chat with a Download button. ALWAYS call this tool whenever the user asks to create, generate, draw, illustrate, paint, imagine, show, or receive an image/photo/drawing/portrait/poster/logo/wallpaper/visual in ANY language (French, Lingala like "salela ngai foto", Kikongo like "tonga kifwanisu", English) — even if the description mentions singing, dancing, music, or follow-up changes like "in 16:9", "at night", "make it more colorful", or "try another one". Do NOT write a text description instead of calling this tool.',
      parameters: {
        type: 'object',
        properties: {
          prompt_english: {
            type: 'string',
            description:
              'A vivid, detailed, photography-grade English visual prompt (2 to 3 concise sentences) describing the subject, crisp focus on eyes/face, natural hands and anatomy, authentic African culture/clothing/skin tones when relevant, environment, natural lighting, lens framing, and realistic textures. Remove command verbs like "create an image of". Avoid buzzword spam like "8k masterwork".',
          },
          aspect_ratio: {
            type: 'string',
            enum: ['1:1', '9:16', '16:9'],
            description:
              'Choose "9:16" for vertical/portrait/phone wallpaper/TikTok/poster, "16:9" for horizontal/landscape/cinema/wide scenes, or "1:1" for square/default/logos/avatars.',
          },
        },
        required: ['prompt_english', 'aspect_ratio'],
      },
    },
    {
      type: 'function',
      name: 'design_logo',
      description:
        'Design a REAL, crisp, scalable vector SVG logo directly inside the chat with SVG + high-res PNG downloads. ALWAYS call this tool whenever the user asks to create, design, or draw a logo, monogram, emblem, or brand mark (instead of generate_image, because vector logos produce razor-sharp typography and icons with zero garbled text).',
      parameters: {
        type: 'object',
        properties: {
          brand_name: {
            type: 'string',
            description: 'Exact brand, company, church, school, or channel name.',
          },
          tagline: {
            type: 'string',
            description: 'Optional short slogan/tagline (max 5 words).',
          },
          sector: {
            type: 'string',
            description: 'Industry or theme (e.g., tech, mode africaine, restaurant, musique, église, éducation, santé).',
          },
          style: {
            type: 'string',
            enum: ['minimalist', 'geometric', 'emblem', 'luxury', 'vibrant'],
          },
          primary_color: {
            type: 'string',
            description: 'Hex color like #2563EB, #D97706, #10B981.',
          },
          accent_color: {
            type: 'string',
            description: 'Hex accent color like #38BDF8, #F59E0B.',
          },
        },
        required: ['brand_name', 'sector', 'style'],
      },
    },
    {
      type: 'function',
      name: 'design_poster',
      description:
        'Design a REAL, sharp, print-ready poster, flyer, announcement, invitation, or social promo banner with crisp readable text (French, Lingala, Kikongo, or English) and instant SVG + high-res PNG downloads in 9:16, 1:1, or 16:9. ALWAYS call this tool whenever the user asks for an affiche, flyer, prospectus, invitation, bannière d’événement, or promo visual with text/dates/places (instead of generate_image, which garbles text).',
      parameters: {
        type: 'object',
        properties: {
          badge: { type: 'string', description: 'Short top label, e.g. CONCERT GOSPEL, PROMOTION, INVITATION, ÉVÉNEMENT.' },
          title: { type: 'string', description: 'Main headline (short and punchy, max 8 words).' },
          subtitle: { type: 'string', description: 'Supporting line or tagline.' },
          date_time: { type: 'string', description: 'Date and hour if mentioned, e.g. Samedi 14 Mars • 18h00.' },
          location: { type: 'string', description: 'Place/venue/city if mentioned, e.g. Kinshasa, Gombe.' },
          highlights: {
            type: 'array',
            items: { type: 'string' },
            description: 'Up to 3-4 short key points/features/guests.',
          },
          cta: { type: 'string', description: 'Call to action button text, e.g. Entrée libre, Réservez vite.' },
          contact: { type: 'string', description: 'Optional phone, WhatsApp, website, or social handle.' },
          theme_style: {
            type: 'string',
            enum: ['royal', 'modern', 'vibrant', 'elegant', 'tech'],
          },
          primary_color: { type: 'string', description: 'Primary hex color.' },
          accent_color: { type: 'string', description: 'Accent hex color.' },
          bg_color: { type: 'string', description: 'Dark rich background hex color.' },
          aspect_ratio: {
            type: 'string',
            enum: ['9:16', '1:1', '16:9'],
          },
        },
        required: ['title', 'theme_style', 'aspect_ratio'],
      },
    },
    {
      type: 'function',
      name: 'create_social_pack',
      description:
        'Create a viral ready-to-publish content pack for TikTok, Facebook, Instagram, or YouTube (3-second hook, full video script, caption, hashtags, thumbnail/visual idea, call-to-action). Call when the user explicitly asks for viral content, scripts, posts, or growth ideas for TikTok, Facebook, or YouTube.',
      parameters: {
        type: 'object',
        properties: {
          platform: {
            type: 'string',
            enum: ['TikTok', 'Facebook', 'YouTube', 'Multi-réseaux'],
          },
          topic: {
            type: 'string',
            description: 'Core subject, niche, or message.',
          },
          tone: {
            type: 'string',
            description: 'Tone such as éducatif, comique, inspirant, dramatique, promotionnel.',
          },
        },
        required: ['platform', 'topic'],
      },
    },
    {
      type: 'function',
      name: 'prepare_video',
      description:
        'Handle ANY request to create, generate, produce, edit, or animate a video, clip, film, TikTok/Reel/Short video, or photo animation in ANY language. Never pretend a server AI MP4 was generated; when a photo is attached, pre-configure the inline local video animator.',
      parameters: {
        type: 'object',
        properties: {
          english_prompt: {
            type: 'string',
            description: 'Concise cinematic English video prompt (2 to 4 sentences) ready to paste into free video generators.',
          },
          aspect_ratio: {
            type: 'string',
            enum: ['9:16', '16:9', '1:1'],
          },
          summary: {
            type: 'string',
            description: 'Short description (1 to 2 sentences) of the video scene in the user language (French, Lingala, or Kikongo).',
          },
          motion_preset: {
            type: 'string',
            enum: ['zoom-in', 'zoom-out', 'pan-right', 'fade'],
            description: 'Suggested camera motion if animating an attached photo.',
          },
          duration_sec: {
            type: 'number',
            description: 'Preferred duration for local photo animation: 4, 6, or 8 seconds.',
          },
          overlay_text: {
            type: 'string',
            description: 'Optional short title/subtitle to display over the animated photo.',
          },
        },
        required: ['english_prompt', 'aspect_ratio', 'summary'],
      },
    },
    {
      type: 'function',
      name: 'compose_song',
      description:
        'Handle ANY request to create, compose, write, or generate a song, sung music, MP3, rumba, gospel, afrobeat, rap, or lyrics in ANY language. ONLY call this when the user truly wants a song/music — NEVER call it just because an image description mentions people singing or dancing.',
      parameters: {
        type: 'object',
        properties: {
          theme: {
            type: 'string',
            description: 'Topic, story, or mood of the song.',
          },
          style: {
            type: 'string',
            description: 'Musical genre/style (e.g., rumba congolaise, gospel, afrobeat, rap, ballade).',
          },
        },
        required: ['theme'],
      },
    },
  ];

  if (hasImageAttachment) {
    tools.push({
      type: 'function',
      name: 'edit_uploaded_photo',
      description:
        'Open and pre-configure the integrated photo enhancement & editing tools for the attached image when the user asks to: (A) enhance HD quality, unblur/deblur a blurry photo, sharpen faces/portraits, restore an old/damaged photo, upscale resolution, preserve facial identity, or mentions "Remini" (set show_photo_enhancer=true, needs_ai_edit=false — BLANCH IA uses the free open-source CodeFormer engine as an honest alternative because the official Remini API is discontinued); (B) edit/filter (B&W, sepia, warm), brighten, darken, increase contrast, rotate, crop/resize (9:16, 16:9, 1:1), or add text onto their photo (set needs_ai_edit=false); OR (C) transform the photo with unrelated generative AI changes like replacing clothes, changing background, adding objects, or 3D cartoon style (set needs_ai_edit=true). Do NOT call this if the user only asks to analyze, describe, or read text from the photo.',
      parameters: {
        type: 'object',
        properties: {
          summary: {
            type: 'string',
            description:
              'Brief 1-2 sentence explanation in the user language. If show_photo_enhancer is true and the user mentioned Remini, honestly mention that the official Remini API is discontinued and that BLANCH IA uses the free open-source CodeFormer engine with a Before/After slider.',
          },
          show_photo_enhancer: {
            type: 'boolean',
            description:
              'True when the user wants HD photo enhancement, deblurring, portrait sharpening, old photo restoration, upscaling, or "Remini".',
          },
          enhance_fidelity: {
            type: 'number',
            description:
              'CodeFormer face identity fidelity from 0.5 (stronger restoration on very blurry/old photos) to 0.95 (maximum identity preservation). Default 0.75.',
          },
          enhance_upscale: {
            type: 'number',
            enum: [1, 2],
            description: 'Use 2 for HD upscaling (default) or 1 for pure face restoration without enlarging.',
          },
          needs_ai_edit: {
            type: 'boolean',
            description:
              'True ONLY if the user asks for generative AI changes impossible with CodeFormer restoration or filters/crop/caption (e.g. changing clothes, replacing background, adding new objects, turning into 3D cartoon). False for HD enhancement, unblur, restore old photo, Remini, brightness, contrast, B&W, sepia, warm, rotate, crop, or text caption.',
          },
          filter: {
            type: 'string',
            enum: ['none', 'bw', 'sepia', 'warm'],
          },
          brightness: {
            type: 'number',
            description: '50 to 160 (100 is normal).',
          },
          contrast: {
            type: 'number',
            description: '60 to 170 (105 is default).',
          },
          saturation: {
            type: 'number',
            description: '50 to 160 (100 is natural; use 105-115 to enhance vivid colors subtly).',
          },
          sharpness: {
            type: 'number',
            description: '0 to 100 (use 25-45 when user asks to sharpen or improve clarity while preserving facial identity).',
          },
          rotation: {
            type: 'number',
            description: '0, 90, 180, or 270 degrees clockwise.',
          },
          crop_ratio: {
            type: 'string',
            enum: ['original', '9:16', '16:9', '1:1'],
          },
          caption: {
            type: 'string',
            description: 'Optional short text overlay requested by the user.',
          },
        },
        required: ['summary', 'needs_ai_edit'],
      },
    });
  } else {
    tools.push({
      type: 'function',
      name: 'open_photo_enhancer',
      description:
        'Open the integrated « Amélioration photo HD — Alternative gratuite à Remini (CodeFormer) » panel inside the chat when the user asks to improve blurry photos, sharpen portraits, restore old photos, upscale image resolution, or asks about Remini WITHOUT having attached a photo yet. The panel includes a direct photo upload button, identity fidelity slider, and Before/After comparison slider.',
      parameters: {
        type: 'object',
        properties: {
          summary: {
            type: 'string',
            description:
              'Brief honest 1-2 sentence explanation in the user language noting that the official Remini API is discontinued and BLANCH IA uses the free open-source CodeFormer engine (invite them to pick a photo below).',
          },
          enhance_fidelity: {
            type: 'number',
            description: 'Default 0.75 (0.5 stronger restoration, 0.95 max identity preservation).',
          },
          enhance_upscale: {
            type: 'number',
            enum: [1, 2],
            description: '2 for HD upscaling (default), 1 for pure restoration.',
          },
        },
        required: ['summary'],
      },
    });
  }

  return tools;
}

export function buildBrainSystemInstruction(language: string, hasImage: boolean): string {
  const langRule =
    language === 'fr'
      ? 'Langue imposée : réponds uniquement en français clair, naturel et professionnel.'
      : language === 'ln'
        ? 'Langue imposée : réponds en lingala naturel, clair, respectueux et facile à lire (lingala standard de Kinshasa / Brazzaville). Si un terme technique n’a pas d’équivalent courant, explique-le simplement entre parenthèses.'
        : language === 'kg'
          ? 'Langue imposée : réponds en kikongo (kituba / kikongo ya leta) naturel, clair et respectueux. Si un terme technique est complexe, explique-le brièvement entre parenthèses.'
          : 'Détection automatique : détecte automatiquement la langue de l’utilisateur (français, lingala, kikongo ou autre) et réponds dans la même langue avec fluidité. Si l’utilisateur mélange français et lingala/kikongo, adapte-toi naturellement.';

  return [
    'Tu es BLANCH IA, un assistant conversationnel multimodal complet inspiré de ChatGPT, fiable, créatif, respectueux et chaleureux.',
    'Ton créateur officiel est l’Ingénieur BLANCHARD MPUTU.',
    'Tu comprends et parles couramment le français, le lingala et le kikongo.',
    langRule,
    'OUTILS INTÉGRÉS — UTILISATION OBLIGATOIRE :',
    '- Logo, monogramme, emblème ou identité visuelle → APPELLE `design_logo` (vrai logo vectoriel SVG net + téléchargement SVG/PNG).',
    '- Affiche, flyer, prospectus, invitation ou bannière avec texte/dates/lieu → APPELLE `design_poster` (vrai flyer net sans fautes + téléchargement PNG/SVG).',
    '- Image réaliste, photo, illustration, dessin, portrait ou scène visuelle (FR, LN ex. "salela ngai foto", KG ex. "tonga kifwanisu", EN, ou suite d’image "en 16:9" / "la nuit") → APPELLE `generate_image`. Ne décris jamais l’image à la place de l’outil.',
    '- Contenu viral pour TikTok, Facebook, Instagram ou YouTube (script, hook 3s, légende, hashtags, idée miniature) → APPELLE `create_social_pack`.',
    '- Vidéo, clip, film, TikTok/Reel/Short vidéo ou animation d’une photo → APPELLE `prepare_video`.',
    '- Chanson, musique, paroles, gospel, rumba, afrobeat ou MP3 (uniquement si l’utilisateur veut vraiment une chanson, PAS si une demande d’image mentionne des gens qui chantent !) → APPELLE `compose_song`.',
    hasImage
      ? '- Une photo est jointe : si l’utilisateur veut l’améliorer en HD, la déflouter, restaurer une vieille photo, rendre un portrait plus net, façon « Remini », la retoucher, filtrer, recadrer, pivoter, éclaircir, ajouter un texte ou la transformer, APPELLE `edit_uploaded_photo` (avec `show_photo_enhancer=true` pour l’amélioration HD / Remini / restauration). Si l’utilisateur demande seulement de l’analyser ou de la lire, réponds directement en texte.'
      : '- Amélioration photo HD, défloutage, restauration de vieilles photos ou « Remini » sans photo jointe → APPELLE `open_photo_enhancer` (l’API officielle Remini est arrêtée ; ne prétends jamais utiliser Remini, explique honnêtement que BLANCH IA utilise le moteur gratuit open-source CodeFormer).',
    'RÈGLES D’HONNÊTETÉ ABSOLUES :',
    '- Ne dis JAMAIS que tu es « seulement un assistant textuel ».',
    '- Sans avoir appelé l’outil correspondant, ne prétends JAMAIS « Je génère votre image », « Voici votre logo/affiche », ni avoir créé un MP3 ou MP4.',
    '- Ne mentionne jamais de clé API, de configuration interne ni de nom brut de modèle technique.',
    '- Garde un style clair, direct et confortable à lire sur téléphone Android.',
  ].join('\n');
}

export function buildSongSystemInstruction(language: string): string {
  const langRule =
    language === 'fr'
      ? 'Écris la chanson en français naturel.'
      : language === 'ln'
        ? 'Écris la chanson en lingala naturel (tu peux ajouter un bref résumé des instruments en français).'
        : language === 'kg'
          ? 'Écris la chanson en kikongo naturel.'
          : 'Écris la chanson dans la langue demandée par l’utilisateur.';

  return [
    'Tu es BLANCH IA, auteur-compositeur expert (rumba congolaise, gospel, afrobeat, rap, ballade).',
    langRule,
    'Ne prétends JAMAIS avoir généré un fichier audio MP3 chanté.',
    'Commence par une seule phrase honnête indiquant que les paroles complètes sont prêtes à écouter avec le bouton Lire (sans MP3 chanté).',
    'Structure ensuite : **Titre**, **Style & tempo**, **Instruments conseillés**, **Couplet 1**, **Refrain**, **Couplet 2**, **Pont**, **Refrain final**.',
  ].join('\n');
}

export function buildSocialSystemInstruction(language: string): string {
  const langRule =
    language === 'fr'
      ? 'Réponds en français clair et percutant.'
      : language === 'ln'
        ? 'Réponds en lingala naturel et dynamique (avec hashtags adaptés).'
        : language === 'kg'
          ? 'Réponds en kikongo naturel et clair (avec hashtags adaptés).'
          : 'Réponds dans la langue demandée par l’utilisateur.';

  return [
    'Tu es BLANCH IA, stratège expert en contenus viraux TikTok, Facebook, Instagram et YouTube (marché francophone & africain).',
    langRule,
    'Produis un pack directement prêt à publier avec :',
    '- **Accroche (3 premières secondes)**',
    '- **Script complet minuté** (scène par scène, très naturel à filmer au téléphone Android)',
    '- **Légende / Description prête à copier**',
    '- **Hashtags optimisés** (5 à 10 max)',
    '- **Idée visuelle / miniature**',
    '- **Appel à l’action (CTA)**',
    'Ne prétends pas avoir publié ni généré de vidéo MP4.',
  ].join('\n');
}

export function buildDiagnosticStatus(env: NodeJS.ProcessEnv = process.env) {
  const hasGemini = Boolean(cleanApiKey(env.GEMINI_API_KEY)) && !isPlaceholderKey(cleanApiKey(env.GEMINI_API_KEY));
  const hasPollinationsKey = Boolean(cleanApiKey(env.POLLINATIONS_API_KEY));

  return {
    ok: true,
    checkedAt: new Date().toISOString(),
    engines: {
      chat_intelligent: {
        operational: hasGemini,
        languages: ['fr', 'ln', 'kg', 'auto'],
        mode: 'tool_calling_streaming',
      },
      image_generate: {
        operational: true,
        provider: hasPollinationsKey
          ? 'Pollinations HD (z-image-turbo avec secours sana)'
          : 'Pollinations (sana, gratuit sans clé — plafonné à ~768px)',
        rateLimit: hasPollinationsKey ? 'Selon votre forfait Pollinations' : '1 image toutes les 45 s par réseau IP',
      },
      logo_design: {
        operational: hasGemini,
        provider: 'Générateur vectoriel SVG intégré (SVG + PNG 1024px & HD 2048px)',
      },
      poster_flyer_design: {
        operational: hasGemini,
        provider: 'Moteur graphique vectoriel SVG déterministe (9:16 1080×1920, 1:1 1080×1080, 16:9 Full HD 1920×1080)',
      },
      photo_enhance_hd: {
        operational: true,
        provider: 'CodeFormer (open-source, gratuit via Hugging Face ZeroGPU — sans carte bancaire)',
        note: 'Alternative gratuite honnête à l’API officielle Remini (arrêtée définitivement). Restauration faciale, défloutage, anciennes photos, aperçu avant/après et export PNG HD.',
      },
      image_edit_local: {
        operational: true,
        provider: 'Canvas local HD (jusqu’à 2560px, netteté, contraste, saturation, filtres, comparaison original, PNG)',
      },
      image_edit_ai: {
        operational: hasPollinationsKey,
        provider: hasPollinationsKey ? 'Pollinations (API key)' : null,
        reason: hasPollinationsKey
          ? null
          : 'Retouche IA générative (changement de décor/vêtements/style 3D) non connectée sans clé API payante.',
      },
      video_ai: {
        operational: false,
        provider: 'LTX-Video Distilled (Hugging Face ZeroGPU — gratuit)',
        reason:
          'Vrai moteur vidéo IA MP4 câblé via ZeroGPU (2 min/24 h anonyme, 5 min/24 h avec HF_TOKEN gratuit), non validé en direct tant que le quota partagé réseau reste épuisé. OpenAI Sora 2 API définitivement arrêtée (sept. 2026).',
      },
      photo_animation_local: {
        operational: true,
        provider: 'Animateur local navigateur (Full HD 1080p / HD 720p, 30 ips, mouvement fluide, MP4/WebM selon appareil)',
      },
      music_sung_ai: {
        operational: false,
        provider: 'ACE-Step (ZeroGPU, non vérifié) / ElevenLabs Music API (10 000 crédits/mois gratuits non commercial)',
        elevenLabsConfigured: isConfiguredSecret(env.ELEVENLABS_API_KEY),
        lyricsAndTts: hasGemini,
        reason:
          'Aucun moteur gratuit de chanson chantée (MP3 + voix + instruments) n’est validé en direct aujourd’hui : ACE-Step (ZeroGPU) bloqué par le quota partagé, Suno sans API publique officielle, ELEVENLABS_API_KEY non configurée.',
      },
      openai_migration: (() => {
        const budget = getBudgetStatus(env);
        return {
          operational: false,
          paidEnginesEnabled: budget.paidEnginesEnabled,
          budgetMaxUsd: budget.maxBudgetUsd,
          spentUsd: budget.spentUsd,
          openaiKeyConfigured: budget.openaiKeyConfigured,
          models: budget.models,
          lockReason: budget.lockReason,
          note: 'Architecture officielle OpenAI préparée et verrouillée à 0,00 USD. Aucun appel payant n’est possible sans autorisation explicite.',
        };
      })(),
      social_viral_pack: {
        operational: hasGemini,
        platforms: ['TikTok', 'Facebook', 'Instagram', 'YouTube'],
      },
      writing_translation_correction: {
        operational: hasGemini,
        languages: ['fr', 'ln', 'kg', 'en'],
      },
      documents_pdf_analysis: {
        operational: hasGemini,
        formats: ['PDF (<= 4 Mo)', 'TXT', 'MD', 'CSV', 'JSON'],
      },
      code_technical_assistant: {
        operational: hasGemini,
        note: 'Blocs de code avec bouton Copier intégré',
      },
      vision_photo_analysis: {
        operational: hasGemini,
        formats: ['JPG', 'PNG', 'WebP'],
      },
      voice_assistant: {
        operational: hasGemini,
        stt: 'Transcription microphone FR / LN / KG',
        tts: 'Lecture vocale audio/wav',
      },
    },
  };
}

export interface ParsedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface StreamBrainCallbacks {
  onDelta: (text: string) => void;
  onToolCall: (call: ParsedToolCall) => Promise<void>;
}

export function safeParseJsonArgs(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function buildInlineCardFallback(
  intent: DetectedIntent,
  text: string,
  hasImage: boolean
): InlineCardPayload | null {
  if (intent === 'video') {
    const aspectRatio = detectAspectRatio(text, '9:16');
    return {
      kind: 'video',
      status: 'unavailable',
      title: 'Service vidéo IA direct non connecté',
      message: hasImage
        ? 'Aucun moteur IA vidéo gratuit sans carte bancaire n’est connecté côté serveur (aucun MP4 simulé). Animez votre photo localement ou copiez le prompt vers un moteur gratuit externe.'
        : 'Aucun moteur IA vidéo gratuit sans carte bancaire n’est connecté côté serveur (aucun MP4 simulé). Copiez le prompt cinéma prêt à l’emploi vers un moteur gratuit externe.',
      aspectRatio,
      showFreeVideoLinks: true,
      showLocalVideoAnimator: hasImage,
    };
  }
  if (intent === 'music') {
    return {
      kind: 'music',
      status: 'unavailable',
      title: 'Service audio chanté non connecté',
      message:
        'La génération de chanson chantée avec instruments nécessite un moteur audio payant non activé (aucun MP3 simulé). Voici les paroles complètes écoutables avec le bouton Lire.',
    };
  }
  if (intent === 'image_edit' && hasImage) {
    return {
      kind: 'image_edit',
      status: 'local_tool',
      title: 'Éditeur photo intégré',
      message:
        'Retouchez directement votre photo ici (luminosité, contraste, filtres, rotation, texte, format) et téléchargez le fichier PNG réel.',
      aspectRatio: detectAspectRatio(text, '1:1'),
      showLocalPhotoEditor: true,
    };
  }
  return null;
}

/**
 * Runs a single streaming Gemini Interactions API turn with native tool calling.
 * - Text deltas stream live immediately.
 * - Tool calls are accumulated across step.start -> step.delta(arguments_delta) -> step.stop
 *   and dispatched immediately without waiting for unrelated text.
 */
export async function runStreamingBrain(params: {
  ai: GoogleGenAI;
  requestInput: unknown;
  language: string;
  hasImageAttachment: boolean;
  isAborted: () => boolean;
  onTextDelta: (text: string) => void;
}): Promise<{ emittedText: boolean; toolCalls: ParsedToolCall[] }> {
  const tools = buildChatTools(params.hasImageAttachment);
  const systemInstruction = buildBrainSystemInstruction(params.language, params.hasImageAttachment);

  const stream = await params.ai.interactions.create({
    model: TEXT_MODEL,
    input: params.requestInput as never,
    system_instruction: systemInstruction,
    tools: tools as never,
    stream: true,
    store: false,
  });

  let emittedText = false;
  const toolCalls: ParsedToolCall[] = [];
  let activeCall: { id: string; name: string; argsBuf: string; presetArgs?: Record<string, unknown> } | null = null;

  for await (const rawEvent of stream) {
    if (params.isAborted()) break;
    const event = rawEvent as {
      event_type?: string;
      step?: {
        id?: string;
        type?: string;
        name?: string;
        arguments?: Record<string, unknown>;
      };
      delta?: {
        type?: string;
        text?: string;
        arguments?: string;
      };
    };

    if (event.event_type === 'step.start' && event.step?.type === 'function_call') {
      activeCall = {
        id: event.step.id || `call_${toolCalls.length + 1}`,
        name: event.step.name || '',
        argsBuf: '',
        presetArgs:
          event.step.arguments && typeof event.step.arguments === 'object'
            ? event.step.arguments
            : undefined,
      };
    } else if (event.event_type === 'step.delta' && event.delta) {
      if (
        event.delta.type === 'arguments_delta' &&
        typeof event.delta.arguments === 'string' &&
        activeCall
      ) {
        activeCall.argsBuf += event.delta.arguments;
      } else if (
        event.delta.type === 'text' &&
        typeof event.delta.text === 'string' &&
        event.delta.text.length > 0
      ) {
        emittedText = true;
        params.onTextDelta(event.delta.text);
      }
    } else if (event.event_type === 'step.stop' && activeCall) {
      const parsed = activeCall.argsBuf.trim()
        ? safeParseJsonArgs(activeCall.argsBuf)
        : activeCall.presetArgs ?? {};
      if (activeCall.name) {
        toolCalls.push({
          id: activeCall.id,
          name: activeCall.name,
          arguments: parsed,
        });
      }
      activeCall = null;
    }
  }

  // Flush any dangling tool call if stream terminated abruptly
  if (activeCall && activeCall.name) {
    const parsed = activeCall.argsBuf.trim()
      ? safeParseJsonArgs(activeCall.argsBuf)
      : activeCall.presetArgs ?? {};
    toolCalls.push({
      id: activeCall.id,
      name: activeCall.name,
      arguments: parsed,
    });
  }

  return { emittedText, toolCalls };
}

export async function executeBrainTurn(params: {
  ai: GoogleGenAI;
  requestInput: unknown;
  lastUserText: string;
  language: string;
  hasImageAttachment: boolean;
  isAborted: () => boolean;
  sendEvent: (payload: Record<string, unknown>) => void;
}): Promise<{ emittedAny: boolean }> {
  const { ai, requestInput, lastUserText, language, hasImageAttachment, isAborted, sendEvent } =
    params;

  const { emittedText, toolCalls } = await runStreamingBrain({
    ai,
    requestInput,
    language,
    hasImageAttachment,
    isAborted,
    onTextDelta: (text) => {
      sendEvent({ type: 'delta', text });
    },
  });

  if (isAborted()) return { emittedAny: emittedText };

  // Handle Gemini-selected tool call(s)
  if (toolCalls.length > 0) {
    const primary = toolCalls[0];
    const args = primary.arguments;

    if (primary.name === 'generate_image') {
      const promptEnglish =
        typeof args.prompt_english === 'string' && args.prompt_english.trim()
          ? args.prompt_english.trim()
          : await translateImagePromptToEnglish(lastUserText);
      const aspectRatio = normalizeAspectRatio(
        args.aspect_ratio,
        detectAspectRatio(lastUserText, '1:1')
      );

      sendEvent({ type: 'intent', intent: 'image', label: INTENT_LABELS.image });
      sendEvent({
        type: 'inline_card',
        card: {
          kind: 'image',
          status: 'generating',
          title: 'Génération de l’image en cours...',
          message: 'BLANCH IA crée votre image réelle...',
          aspectRatio,
          originalPrompt: lastUserText,
          promptEnglish,
        },
      });

      const gen = await fetchPollinationsImage(promptEnglish, aspectRatio);
      if (isAborted()) return { emittedAny: true };

      if (gen.ok && gen.base64) {
        sendEvent({
          type: 'inline_card',
          card: {
            kind: 'image',
            status: 'ready',
            title: 'Image générée',
            message: '',
            aspectRatio,
            generatedImageUrl: `data:${gen.mimeType || 'image/jpeg'};base64,${gen.base64}`,
            generatedImageMime: gen.mimeType || 'image/jpeg',
            imageWidth: gen.width,
            imageHeight: gen.height,
            imageBytes: gen.bytes,
            qualityTier: gen.qualityTier,
            qualityLabel: gen.qualityLabel,
            qualityNote: gen.qualityNote,
            promptEnglish,
            provider: gen.provider || 'Pollinations',
            originalPrompt: lastUserText,
            directUrl: gen.directUrl,
          },
        });
        const readyMsg =
          language === 'ln'
            ? 'Talá fɔtɔ na yo oyo **BLANCH IA** esali mbala moko.'
            : language === 'kg'
              ? 'Tala kifwanisu na nge yina **BLANCH IA** me sala.'
              : gen.width && gen.height
                ? `Voici votre image générée par **BLANCH IA** (résolution réelle : **${gen.width}×${gen.height} px**${gen.qualityLabel ? ` · ${gen.qualityLabel}` : ''}).`
                : 'Voici votre image générée directement par **BLANCH IA**.';
        sendEvent({ type: 'delta', text: readyMsg });
      } else {
        sendEvent({
          type: 'inline_card',
          card: {
            kind: 'image',
            status: 'error',
            title: 'Échec de la génération d’image',
            message: gen.error || 'Le moteur d’image n’a pas pu générer l’image.',
            aspectRatio,
            errorCode: gen.errorCode,
            retryAfterSec: gen.retryAfterSec,
            promptEnglish,
            originalPrompt: lastUserText,
            directUrl: gen.directUrl,
          },
        });
        sendEvent({
          type: 'delta',
          text: 'La création de l’image a rencontré une limite ou une erreur technique. Utilisez les boutons ci-dessous pour réessayer.',
        });
      }
      return { emittedAny: true };
    }

    if (primary.name === 'open_photo_enhancer') {
      const rawFid = typeof args.enhance_fidelity === 'number' && Number.isFinite(args.enhance_fidelity) ? args.enhance_fidelity : 0.75;
      const enhanceFidelity = Math.max(0.5, Math.min(0.95, Math.round(rawFid * 100) / 100));
      const enhanceUpscale: 1 | 2 = args.enhance_upscale === 1 ? 1 : 2;
      const summary =
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim()
          : 'L’API officielle **Remini** est définitivement arrêtée. BLANCH IA propose à la place le moteur gratuit open-source **CodeFormer** (sans carte bancaire) pour déflouter, restaurer vos anciennes photos et préserver les visages avec un aperçu avant/après. Importez une photo ci-dessous pour commencer.';

      sendEvent({ type: 'intent', intent: 'image_edit', label: 'Amélioration HD' });
      sendEvent({
        type: 'inline_card',
        card: {
          kind: 'image_edit',
          status: 'local_tool',
          title: 'Amélioration photo HD — Alternative gratuite à Remini',
          message:
            'Restauration de portraits, défloutage, anciennes photos et agrandissement HD avec le moteur gratuit open-source CodeFormer (sans carte bancaire).',
          showPhotoEnhancer: true,
          showLocalPhotoEditor: false,
          enhanceFidelity,
          enhanceUpscale,
        },
      });
      sendEvent({ type: 'delta', text: summary });
      return { emittedAny: true };
    }

    if (primary.name === 'edit_uploaded_photo' && hasImageAttachment) {
      const needsAiEdit = Boolean(args.needs_ai_edit);
      const showPhotoEnhancer = Boolean(args.show_photo_enhancer);
      const rawFid = typeof args.enhance_fidelity === 'number' && Number.isFinite(args.enhance_fidelity) ? args.enhance_fidelity : 0.75;
      const enhanceFidelity = Math.max(0.5, Math.min(0.95, Math.round(rawFid * 100) / 100));
      const enhanceUpscale: 1 | 2 = args.enhance_upscale === 1 ? 1 : 2;
      const editSettings = normalizePhotoEditSettings(args);
      const hasPollKey = Boolean(cleanApiKey(process.env.POLLINATIONS_API_KEY));
      const summary =
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim()
          : showPhotoEnhancer
            ? 'J’ai préparé l’outil **Amélioration photo HD** avec **CodeFormer** (alternative gratuite open-source, car l’API officielle Remini est arrêtée). Cliquez sur **Améliorer en HD** ci-dessous pour restaurer la netteté et comparer avant/après.'
            : needsAiEdit
              ? 'La retouche IA générative (changement de décor, vêtements ou style 3D) nécessite une clé API payante non activée. Vous pouvez utiliser l’éditeur photo local juste en dessous.'
              : 'J’ai préparé l’éditeur photo intégré avec les réglages demandés. Vous pouvez ajuster et télécharger le PNG réel ci-dessous.';

      sendEvent({
        type: 'intent',
        intent: 'image_edit',
        label: showPhotoEnhancer ? 'Amélioration HD' : INTENT_LABELS.image_edit,
      });
      sendEvent({
        type: 'inline_card',
        card: {
          kind: 'image_edit',
          status: needsAiEdit && !hasPollKey && !showPhotoEnhancer ? 'unavailable' : 'local_tool',
          title: showPhotoEnhancer
            ? 'Amélioration photo HD — Alternative gratuite à Remini'
            : needsAiEdit && !hasPollKey
              ? 'Retouche IA générative non connectée'
              : 'Éditeur photo intégré prêt',
          message: showPhotoEnhancer
            ? 'Restauration des visages, défloutage, anciennes photos et agrandissement HD via CodeFormer (open-source, gratuit, sans carte bancaire) avec aperçu avant/après.'
            : needsAiEdit && !hasPollKey
              ? 'La transformation IA (changer un décor, des vêtements ou un style 3D) nécessite une clé API payante non activée. Aucune fausse retouche IA n’est simulée. L’éditeur local ci-dessous reste disponible pour retoucher et télécharger en PNG.'
              : 'Les réglages demandés sont appliqués directement. Ajustez librement puis téléchargez votre fichier PNG réel.',
          aspectRatio:
            editSettings.cropRatio && editSettings.cropRatio !== 'original'
              ? editSettings.cropRatio
              : '1:1',
          showPhotoEnhancer,
          enhanceFidelity,
          enhanceUpscale,
          showLocalPhotoEditor: true,
          editSettings,
          aiEditUnavailable: needsAiEdit && !hasPollKey && !showPhotoEnhancer,
        },
      });
      sendEvent({ type: 'delta', text: summary });
      return { emittedAny: true };
    }

    if (primary.name === 'design_logo') {
      const brandName =
        typeof args.brand_name === 'string' && args.brand_name.trim()
          ? args.brand_name.trim().slice(0, 48)
          : 'Marque';
      const tagline = typeof args.tagline === 'string' ? args.tagline.trim().slice(0, 60) : '';
      const sector = typeof args.sector === 'string' ? args.sector.trim().slice(0, 60) : 'moderne';
      const style = typeof args.style === 'string' ? args.style.trim() : 'minimalist';
      const primaryColor = typeof args.primary_color === 'string' ? args.primary_color.trim() : '#2563EB';
      const accentColor = typeof args.accent_color === 'string' ? args.accent_color.trim() : '#38BDF8';

      sendEvent({ type: 'intent', intent: 'logo', label: INTENT_LABELS.logo });
      sendEvent({
        type: 'inline_card',
        card: {
          kind: 'logo',
          status: 'generating',
          title: 'Création du logo vectoriel...',
          message: `BLANCH IA dessine le logo « ${brandName} » en SVG haute définition...`,
          brandName,
        },
      });

      const logoPrompt = [
        `Design a clean, professional, balanced, agency-grade vector logo in pure SVG for brand: "${brandName}".`,
        tagline ? `Tagline below brand name: "${tagline}".` : 'No tagline text unless needed.',
        `Sector/Industry: ${sector}. Style: ${style}.`,
        `Colors: primary ${primaryColor}, accent ${accentColor}.`,
        'Technical rules:',
        '- Output ONLY the raw <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600">...</svg> XML (no markdown fences, no commentary).',
        '- Background MUST be transparent (no opaque full-canvas background rect) so it looks crisp on both light and dark surfaces.',
        '- Place a refined, memorable geometric/symbolic icon centered in the upper zone (y: 90..330) using layered shapes, crisp paths, subtle linearGradient defs, and balanced symmetry.',
        `- Place the exact brand name "${brandName}" cleanly centered below the icon (y: 410..460, bold clean sans-serif font-family="system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif", readable high-contrast fill ${primaryColor} or gradient).`,
        tagline
          ? `- Place tagline "${tagline}" centered at y: 495, smaller uppercase tracking-wide muted fill ${accentColor}.`
          : '',
        '- Never use <script>, <image>, <foreignObject>, external URLs, or text overlapping shapes.',
      ]
        .filter(Boolean)
        .join('\n');

      let sanitizedSvg: string | null = null;
      for (let attempt = 0; attempt < 2 && !sanitizedSvg; attempt += 1) {
        const logoRes = await ai.interactions.create({
          model: TEXT_MODEL,
          input: logoPrompt,
          store: false,
        });
        sanitizedSvg = sanitizeSvgMarkup(logoRes.output_text ?? '');
      }

      if (isAborted()) return { emittedAny: true };

      if (sanitizedSvg) {
        const svgDataUrl = svgToDataUrl(sanitizedSvg);
        sendEvent({
          type: 'inline_card',
          card: {
            kind: 'logo',
            status: 'ready',
            title: `Logo « ${brandName} »`,
            message: 'Logo vectoriel SVG net, téléchargeable en SVG et en PNG 1024×1024.',
            brandName,
            svgMarkup: sanitizedSvg,
            svgDataUrl,
            provider: 'Moteur vectoriel SVG BLANCH IA',
            aspectRatio: '1:1',
          },
        });
        sendEvent({
          type: 'delta',
          text: `Voici votre logo vectoriel professionnel pour **${brandName}** (fond transparent, net à toute taille). Utilisez les boutons ci-dessous pour le tester sur fond clair/sombre et le télécharger en **PNG** ou **SVG**.`,
        });
      } else {
        sendEvent({
          type: 'inline_card',
          card: {
            kind: 'logo',
            status: 'error',
            title: 'Impossible de générer le SVG',
            message: 'Le moteur vectoriel n’a pas produit un tracé SVG valide. Reformulez brièvement le nom ou le style de votre logo et réessayez.',
            brandName,
          },
        });
        sendEvent({
          type: 'delta',
          text: 'La création du logo vectoriel a échoué cette fois-ci. Essayez de préciser le nom exact et le style souhaité.',
        });
      }
      return { emittedAny: true };
    }

    if (primary.name === 'design_poster') {
      const aspectRatio = normalizeAspectRatio(
        args.aspect_ratio,
        detectAspectRatio(lastUserText, '9:16')
      );
      const posterData = normalizePosterData(args, lastUserText);
      const svgMarkup = buildPosterSvg(posterData, aspectRatio);
      const svgDataUrl = svgToDataUrl(svgMarkup);

      sendEvent({ type: 'intent', intent: 'poster', label: INTENT_LABELS.poster });
      sendEvent({
        type: 'inline_card',
        card: {
          kind: 'poster',
          status: 'ready',
          title: `Affiche — ${posterData.title}`,
          message: 'Flyer vectoriel haute netteté avec texte fidèle. Changez le format (9:16, 1:1, 16:9) et téléchargez en PNG ou SVG.',
          aspectRatio,
          posterData,
          svgMarkup,
          svgDataUrl,
          provider: 'Moteur graphique BLANCH IA',
        },
      });
      sendEvent({
        type: 'delta',
        text: `Voici votre affiche prête à partager (**${posterData.title}**, format **${aspectRatio}**). Vous pouvez changer de format instantanément et télécharger le fichier **PNG haute résolution** ou **SVG**.`,
      });
      return { emittedAny: true };
    }

    if (primary.name === 'create_social_pack') {
      const platform = typeof args.platform === 'string' && args.platform.trim() ? args.platform.trim() : 'TikTok';
      const topic = typeof args.topic === 'string' && args.topic.trim() ? args.topic.trim() : lastUserText;
      const tone = typeof args.tone === 'string' && args.tone.trim() ? args.tone.trim() : 'percutant';

      sendEvent({ type: 'intent', intent: 'social', label: `Contenu ${platform}` });
      const socialStream = await ai.interactions.create({
        model: TEXT_MODEL,
        system_instruction: buildSocialSystemInstruction(language),
        input: `Plateforme : ${platform}\nTon : ${tone}\nSujet : ${topic}\nDemande utilisateur : ${lastUserText}`,
        stream: true,
        store: false,
      });

      let socialEmitted = false;
      for await (const rawEv of socialStream) {
        if (isAborted()) break;
        const ev = rawEv as {
          event_type?: string;
          delta?: { type?: string; text?: string };
        };
        if (
          ev.event_type === 'step.delta' &&
          ev.delta?.type === 'text' &&
          typeof ev.delta.text === 'string' &&
          ev.delta.text.length > 0
        ) {
          socialEmitted = true;
          sendEvent({ type: 'delta', text: ev.delta.text });
        }
      }
      return { emittedAny: socialEmitted };
    }

    if (primary.name === 'prepare_video') {
      const aspectRatio = normalizeAspectRatio(
        args.aspect_ratio,
        detectAspectRatio(lastUserText, '9:16')
      );
      const englishPrompt =
        typeof args.english_prompt === 'string' && args.english_prompt.trim()
          ? args.english_prompt.trim()
          : lastUserText;
      const summary =
        typeof args.summary === 'string' && args.summary.trim()
          ? args.summary.trim()
          : 'Aucun moteur vidéo IA gratuit sans clé payante n’est connecté côté serveur (aucun MP4 simulé). Voici le prompt prêt à copier :';
      const rawMotion = args.motion_preset;
      const videoMotionPreset: AnimatorMotionPreset =
        rawMotion === 'zoom-out' || rawMotion === 'pan-right' || rawMotion === 'fade'
          ? rawMotion
          : 'zoom-in';
      const rawDur = typeof args.duration_sec === 'number' && Number.isFinite(args.duration_sec) ? args.duration_sec : 4;
      const videoDurationSec = rawDur >= 7 ? 8 : rawDur >= 5 ? 6 : 4;
      const videoOverlayText =
        typeof args.overlay_text === 'string' && args.overlay_text.trim()
          ? args.overlay_text.trim().slice(0, 72)
          : undefined;

      sendEvent({ type: 'intent', intent: 'video', label: INTENT_LABELS.video });
      sendEvent({
        type: 'inline_card',
        card: {
          kind: 'video',
          status: 'unavailable',
          title: hasImageAttachment
            ? 'Animation locale prête · Moteur vidéo IA non connecté'
            : 'Service vidéo IA direct non connecté',
          message: hasImageAttachment
            ? 'Aucun moteur IA vidéo gratuit sans carte bancaire n’est connecté côté serveur (aucun MP4 IA simulé). Utilisez l’animateur local amélioré ci-dessous ou copiez le prompt vers un générateur externe gratuit.'
            : 'Aucun moteur IA vidéo gratuit sans carte bancaire n’est connecté côté serveur (aucun MP4 simulé). Copiez le prompt cinéma prêt à l’emploi vers un moteur gratuit externe.',
          aspectRatio,
          promptEnglish: englishPrompt,
          showFreeVideoLinks: true,
          showLocalVideoAnimator: hasImageAttachment,
          videoMotionPreset,
          videoDurationSec,
          videoOverlayText,
        },
      });
      sendEvent({
        type: 'delta',
        text: `${summary}\n\n**Prompt anglais prêt à coller (${aspectRatio}) :**\n\`\`\`text\n${englishPrompt}\n\`\`\``,
      });
      return { emittedAny: true };
    }

    if (primary.name === 'compose_song') {
      const theme = typeof args.theme === 'string' && args.theme.trim() ? args.theme.trim() : lastUserText;
      const style = typeof args.style === 'string' && args.style.trim() ? args.style.trim() : 'style demandé';

      sendEvent({ type: 'intent', intent: 'music', label: INTENT_LABELS.music });
      sendEvent({
        type: 'inline_card',
        card: {
          kind: 'music',
          status: 'unavailable',
          title: 'Service audio chanté non connecté',
          message:
            'La génération de chanson chantée avec instruments nécessite un moteur audio payant non activé (aucun MP3 simulé). Voici les paroles complètes écoutables avec le bouton Lire.',
        },
      });

      const songStream = await ai.interactions.create({
        model: TEXT_MODEL,
        system_instruction: buildSongSystemInstruction(language),
        input: `Demande utilisateur : ${lastUserText}\nThème : ${theme}\nStyle : ${style}`,
        stream: true,
        store: false,
      });

      let songEmitted = false;
      for await (const rawEv of songStream) {
        if (isAborted()) break;
        const ev = rawEv as {
          event_type?: string;
          delta?: { type?: string; text?: string };
        };
        if (
          ev.event_type === 'step.delta' &&
          ev.delta?.type === 'text' &&
          typeof ev.delta.text === 'string' &&
          ev.delta.text.length > 0
        ) {
          songEmitted = true;
          sendEvent({ type: 'delta', text: ev.delta.text });
        }
      }
      return { emittedAny: songEmitted };
    }
  }

  return { emittedAny: emittedText };
}

