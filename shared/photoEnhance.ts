import { inspectImageBytes, type ImageQualityTier } from './imageMeta.ts';

export const CODEFORMER_ORIGIN = 'https://sczhou-codeformer.hf.space';
export const CODEFORMER_PROVIDER_LABEL = 'CodeFormer (open-source, gratuit)';
export const MAX_ENHANCE_INPUT_BYTES = 6 * 1024 * 1024; // 6 Mo max decoded image
export const MAX_ENHANCE_UPSCALE_SOURCE_DIM = 1400; // Clamp upscale to 1x above this to keep PNG responsive

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export interface EnhancePhotoInput {
  imageBytes: Uint8Array;
  mimeType: string;
  fileName?: string;
  fidelity?: number; // 0.3..1.0 (default 0.75 preserves facial identity strongly)
  upscale?: 1 | 2; // default 2 (auto-clamped to 1 for already-large photos)
  faceAlign?: boolean; // default true
  backgroundEnhance?: boolean; // default true
  faceUpsample?: boolean; // default true
  timeoutMs?: number; // default 60_000
}

export interface EnhancePhotoSuccess {
  ok: true;
  buffer: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  bytes: number;
  sourceWidth: number;
  sourceHeight: number;
  qualityTier: ImageQualityTier;
  qualityLabel: string;
  fidelity: number;
  upscaleUsed: 1 | 2;
  upscaleNote?: string;
  provider: string;
}

export interface EnhancePhotoFailure {
  ok: false;
  errorCode: 'INVALID_IMAGE' | 'IMAGE_TOO_LARGE' | 'QUOTA_LIMIT' | 'TIMEOUT' | 'SERVICE_ERROR';
  error: string;
}

export type EnhancePhotoResult = EnhancePhotoSuccess | EnhancePhotoFailure;

function sanitizeFileName(raw: string | undefined, mimeType: string): string {
  const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  const cleaned = (raw || 'photo')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/\.[^.]+$/, '')
    .slice(0, 48);
  return `${cleaned || 'photo'}.${ext}`;
}

function normalizeMime(raw: string): string {
  const clean = raw.split(';')[0].trim().toLowerCase();
  if (clean === 'image/jpg') return 'image/jpeg';
  return clean;
}

interface QueueCompletedMessage {
  msg?: string;
  success?: boolean;
  title?: string;
  output?: {
    data?: unknown[];
    error?: string;
    title?: string;
  };
}

function parseQueueCompleted(rawSse: string): QueueCompletedMessage | null {
  const lines = rawSse.split(/\r?\n/);
  let completed: QueueCompletedMessage | null = null;
  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === 'null') continue;
    try {
      const parsed = JSON.parse(raw) as QueueCompletedMessage;
      if (parsed && parsed.msg === 'process_completed') {
        completed = parsed;
      }
    } catch {
      // Ignore non-JSON keepalive lines
    }
  }
  return completed;
}

function buildOptionalAuthHeaders(): Record<string, string> {
  const token = (process.env.HF_TOKEN || '').trim().replace(/^["']|["']$/g, '').trim();
  if (!token || token.toUpperCase().startsWith('YOUR_')) return {};
  return { Authorization: `Bearer ${token}` };
}

function resolveTrustedFileUrl(fileEntry: unknown): string | null {
  if (!fileEntry || typeof fileEntry !== 'object') return null;
  const rec = fileEntry as { url?: unknown; path?: unknown };

  if (typeof rec.url === 'string' && rec.url.trim()) {
    try {
      const parsed = new URL(rec.url.trim());
      if (parsed.origin === CODEFORMER_ORIGIN && parsed.pathname.startsWith('/gradio_api/file=')) {
        return parsed.toString();
      }
    } catch {
      return null;
    }
  }

  if (typeof rec.path === 'string' && rec.path.trim() && !rec.path.includes('..')) {
    return `${CODEFORMER_ORIGIN}/gradio_api/file=${encodeURIComponent(rec.path.trim()).replace(/%2F/g, '/')}`;
  }

  return null;
}

function detectQuotaError(rawText: string): boolean {
  const lower = rawText.toLowerCase();
  return (
    lower.includes('quota') ||
    lower.includes('zerogpu') ||
    lower.includes('exceeded') ||
    lower.includes('rate limit') ||
    lower.includes('too many')
  );
}

/**
 * Enhances / restores a photo (especially blurry portraits and old photos)
 * using the free, open-source sczhou/CodeFormer Hugging Face ZeroGPU Space.
 *
 * Uses Gradio's queue/join + queue/data protocol so real upstream errors
 * (such as ZeroGPU quota exhaustion) are surfaced honestly instead of being
 * masked as `event: error / data: null`.
 *
 * Official Remini API is discontinued — BLANCH IA never uses abandoned APIs
 * or bypasses Remini protections.
 */
export async function enhancePhotoWithCodeFormer(
  input: EnhancePhotoInput
): Promise<EnhancePhotoResult> {
  const mimeType = normalizeMime(input.mimeType);
  if (!ALLOWED_MIMES.has(mimeType)) {
    return {
      ok: false,
      errorCode: 'INVALID_IMAGE',
      error: 'Format d’image non pris en charge (utilisez JPG, PNG ou WebP).',
    };
  }

  if (!input.imageBytes || input.imageBytes.byteLength < 64) {
    return {
      ok: false,
      errorCode: 'INVALID_IMAGE',
      error: 'Le fichier image envoyé est vide ou invalide.',
    };
  }

  if (input.imageBytes.byteLength > MAX_ENHANCE_INPUT_BYTES) {
    return {
      ok: false,
      errorCode: 'IMAGE_TOO_LARGE',
      error: 'Image trop volumineuse (maximum 6 Mo pour l’amélioration HD).',
    };
  }

  const sourceInfo = inspectImageBytes(input.imageBytes, mimeType);
  if (!sourceInfo || sourceInfo.width < 16 || sourceInfo.height < 16) {
    return {
      ok: false,
      errorCode: 'INVALID_IMAGE',
      error: 'Impossible de lire les dimensions de l’image. Vérifiez le fichier JPG, PNG ou WebP.',
    };
  }

  const fidelity =
    typeof input.fidelity === 'number' && Number.isFinite(input.fidelity)
      ? Math.max(0.3, Math.min(1.0, Math.round(input.fidelity * 100) / 100))
      : 0.75;

  const requestedUpscale: 1 | 2 = input.upscale === 1 ? 1 : 2;
  const maxSourceSide = Math.max(sourceInfo.width, sourceInfo.height);
  const upscaleUsed: 1 | 2 =
    requestedUpscale === 2 && maxSourceSide >= MAX_ENHANCE_UPSCALE_SOURCE_DIM ? 1 : requestedUpscale;
  const upscaleNote =
    requestedUpscale === 2 && upscaleUsed === 1
      ? `Photo déjà haute résolution (${sourceInfo.width}×${sourceInfo.height} px) : restauration exécutée en 1× pour préserver la netteté et la rapidité.`
      : undefined;

  const faceAlign = input.faceAlign !== false;
  const backgroundEnhance = input.backgroundEnhance !== false;
  const faceUpsample = input.faceUpsample !== false;
  const timeoutMs = input.timeoutMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;
  const authHeaders = buildOptionalAuthHeaders();

  const remainingMs = () => Math.max(5_000, deadline - Date.now());

  try {
    // Step 1: Upload image to CodeFormer Gradio Space
    const form = new FormData();
    const safeName = sanitizeFileName(input.fileName, mimeType);
    const copiedBytes = new Uint8Array(input.imageBytes.byteLength);
    copiedBytes.set(input.imageBytes);
    form.append('files', new Blob([copiedBytes], { type: mimeType }), safeName);

    const uploadRes = await fetch(`${CODEFORMER_ORIGIN}/gradio_api/upload`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
      signal: AbortSignal.timeout(Math.min(20_000, remainingMs())),
    });

    if (uploadRes.status === 429) {
      return {
        ok: false,
        errorCode: 'QUOTA_LIMIT',
        error:
          'Le quota gratuit temporaire du moteur CodeFormer est atteint. Patientez ou utilisez l’éditeur local hors-ligne ci-dessous.',
      };
    }

    if (!uploadRes.ok) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: `Le moteur gratuit CodeFormer n’a pas accepté l’image (HTTP ${uploadRes.status}). Réessayez.`,
      };
    }

    const uploadedPaths = (await uploadRes.json()) as unknown;
    const remotePath =
      Array.isArray(uploadedPaths) && typeof uploadedPaths[0] === 'string'
        ? uploadedPaths[0]
        : '';

    if (!remotePath) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'Le moteur CodeFormer n’a pas retourné de référence de fichier valide.',
      };
    }

    // Step 2: Join inference queue (fn_index 0 = public "inference" endpoint)
    const sessionHash = `bl${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    const joinRes = await fetch(`${CODEFORMER_ORIGIN}/gradio_api/queue/join`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        data: [
          { path: remotePath, meta: { _type: 'gradio.FileData' } },
          faceAlign,
          backgroundEnhance,
          faceUpsample,
          upscaleUsed,
          fidelity,
        ],
        fn_index: 0,
        session_hash: sessionHash,
      }),
      signal: AbortSignal.timeout(Math.min(15_000, remainingMs())),
    });

    if (joinRes.status === 429) {
      return {
        ok: false,
        errorCode: 'QUOTA_LIMIT',
        error:
          'Le quota gratuit temporaire du moteur CodeFormer est atteint. Patientez ou utilisez l’éditeur local hors-ligne ci-dessous.',
      };
    }

    if (!joinRes.ok) {
      const errText = await joinRes.text().catch(() => '');
      if (detectQuotaError(errText)) {
        return {
          ok: false,
          errorCode: 'QUOTA_LIMIT',
          error:
            'Le quota gratuit quotidien de CodeFormer (Hugging Face ZeroGPU) est temporairement atteint. Réessayez plus tard ou utilisez l’éditeur local hors-ligne.',
        };
      }
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: `Impossible de démarrer l’amélioration photo (HTTP ${joinRes.status}).`,
      };
    }

    // Step 3: Stream queue completion event (exposes exact upstream error reason)
    const queueRes = await fetch(
      `${CODEFORMER_ORIGIN}/gradio_api/queue/data?session_hash=${encodeURIComponent(sessionHash)}`,
      {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          ...authHeaders,
        },
        signal: AbortSignal.timeout(remainingMs()),
      }
    );

    if (!queueRes.ok) {
      return {
        ok: false,
        errorCode: queueRes.status === 429 ? 'QUOTA_LIMIT' : 'SERVICE_ERROR',
        error:
          queueRes.status === 429
            ? 'Le quota gratuit quotidien de CodeFormer est atteint. Réessayez plus tard ou utilisez l’éditeur local.'
            : `Le traitement CodeFormer a échoué (HTTP ${queueRes.status}).`,
      };
    }

    const sseBody = await queueRes.text();
    const completed = parseQueueCompleted(sseBody);

    if (!completed || completed.success !== true) {
      const detail = [completed?.title, completed?.output?.title, completed?.output?.error]
        .filter(Boolean)
        .join(' — ');
      if (detectQuotaError(detail) || detectQuotaError(sseBody)) {
        return {
          ok: false,
          errorCode: 'QUOTA_LIMIT',
          error:
            'Le quota gratuit quotidien du moteur CodeFormer (Hugging Face ZeroGPU) est atteint sur ce réseau (2 min/24 h en anonyme, 5 min/24 h avec un compte Hugging Face gratuit sans carte bancaire). Réessayez après renouvellement ou utilisez l’éditeur local hors-ligne ci-dessous.',
        };
      }
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error:
          'Le moteur gratuit CodeFormer n’a pas pu améliorer cette photo pour le moment. Réessayez dans quelques instants ou utilisez l’éditeur local.',
      };
    }

    const dataArr = Array.isArray(completed.output?.data) ? completed.output.data : [];
    const outputUrl = resolveTrustedFileUrl(dataArr[0]);
    if (!outputUrl) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'Aucun fichier image amélioré valide n’a été retourné par CodeFormer.',
      };
    }

    // Step 4: Download enhanced binary image from trusted origin only
    const imgRes = await fetch(outputUrl, {
      method: 'GET',
      headers: authHeaders,
      redirect: 'error',
      signal: AbortSignal.timeout(Math.min(25_000, remainingMs())),
    });

    if (!imgRes.ok) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: `Téléchargement de la photo améliorée impossible (HTTP ${imgRes.status}).`,
      };
    }

    const outMime = normalizeMime(imgRes.headers.get('content-type') || 'image/png');
    if (!outMime.startsWith('image/')) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'Le fichier retourné par CodeFormer n’est pas une image valide.',
      };
    }

    const outBuf = new Uint8Array(await imgRes.arrayBuffer());
    if (outBuf.byteLength < 1024) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'La photo améliorée retournée est vide ou corrompue.',
      };
    }

    const outInfo = inspectImageBytes(outBuf, outMime);
    if (!outInfo) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'Dimensions de la photo améliorée illisibles.',
      };
    }

    return {
      ok: true,
      buffer: outBuf,
      mimeType: outMime,
      width: outInfo.width,
      height: outInfo.height,
      bytes: outBuf.byteLength,
      sourceWidth: sourceInfo.width,
      sourceHeight: sourceInfo.height,
      qualityTier: outInfo.qualityTier,
      qualityLabel: outInfo.qualityLabel,
      fidelity,
      upscaleUsed,
      upscaleNote,
      provider: CODEFORMER_PROVIDER_LABEL,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('abort');
    return {
      ok: false,
      errorCode: isTimeout ? 'TIMEOUT' : 'SERVICE_ERROR',
      error: isTimeout
        ? 'Le moteur gratuit CodeFormer a dépassé le délai d’attente. Réessayez avec 1× Restaurer ou dans quelques instants.'
        : 'Impossible de joindre le moteur gratuit CodeFormer pour le moment. Réessayez ou utilisez l’éditeur local.',
    };
  }
}
