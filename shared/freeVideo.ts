/**
 * Génération vidéo IA gratuite via Lightricks/ltx-video-distilled (Hugging Face ZeroGPU).
 *
 * IMPORTANT :
 * - Ce moteur produit un VRAI fichier vidéo MP4 généré par IA (scène animée, pas un zoom local).
 * - Quota partagé ZeroGPU : ~2 min/24 h en anonyme, ~5 min/24 h avec HF_TOKEN gratuit (sans CB).
 * - Utilise le protocole queue/join + queue/data pour détecter honnêtement `ZeroGPU quota exceeded`.
 */

export const LTX_VIDEO_ORIGIN = 'https://lightricks-ltx-video-distilled.hf.space';
export const LTX_PROVIDER_LABEL = 'LTX-Video Distilled (open-source, gratuit ZeroGPU)';

const DEFAULT_NEGATIVE =
  'worst quality, inconsistent motion, blurry, jittery, distorted, watermark, text, deformed face, extra limbs';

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
      // Ignore keepalive chunks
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
  const rec = fileEntry as { url?: unknown; path?: unknown; video?: { url?: unknown; path?: unknown } };
  const target = rec.video && typeof rec.video === 'object' ? rec.video : rec;

  if (typeof target.url === 'string' && target.url.trim()) {
    try {
      const parsed = new URL(target.url.trim());
      if (parsed.origin === LTX_VIDEO_ORIGIN && parsed.pathname.startsWith('/gradio_api/file=')) {
        return parsed.toString();
      }
    } catch {
      return null;
    }
  }
  if (typeof target.path === 'string' && target.path.trim() && !target.path.includes('..')) {
    return `${LTX_VIDEO_ORIGIN}/gradio_api/file=${encodeURIComponent(target.path.trim()).replace(/%2F/g, '/')}`;
  }
  return null;
}

function hasMp4Header(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  return (
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 // p
  );
}

function detectQuotaError(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes('quota') ||
    lower.includes('zerogpu') ||
    lower.includes('exceeded') ||
    lower.includes('rate limit')
  );
}

export interface FreeVideoResult {
  ok: true;
  buffer: Uint8Array;
  mimeType: string;
  width: number;
  height: number;
  durationSec: number;
  bytes: number;
  provider: string;
}

export interface FreeVideoFailure {
  ok: false;
  errorCode: 'INVALID_PROMPT' | 'QUOTA_LIMIT' | 'TIMEOUT' | 'SERVICE_ERROR';
  error: string;
}

export async function generateFreeAiVideo(params: {
  promptEnglish: string;
  aspectRatio?: '9:16' | '16:9' | '1:1';
  timeoutMs?: number;
}): Promise<FreeVideoResult | FreeVideoFailure> {
  const prompt = params.promptEnglish.trim();
  if (prompt.length < 4) {
    return {
      ok: false,
      errorCode: 'INVALID_PROMPT',
      error: 'Décrivez la scène vidéo à générer (minimum quelques mots).',
    };
  }

  const ratio = params.aspectRatio || '16:9';
  // Valid multiples of 32 supported by LTX-Video distilled ZeroGPU
  const dims =
    ratio === '9:16'
      ? { width: 512, height: 704 }
      : ratio === '1:1'
        ? { width: 512, height: 512 }
        : { width: 704, height: 512 };
  const durationSec = 2;
  const authHeaders = buildOptionalAuthHeaders();
  const timeoutMs = params.timeoutMs ?? 65_000;
  const sessionHash = `vid${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;

  try {
    const joinRes = await fetch(`${LTX_VIDEO_ORIGIN}/gradio_api/queue/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        data: [
          prompt.slice(0, 600),
          DEFAULT_NEGATIVE,
          null,
          null,
          dims.height,
          dims.width,
          'text-to-video',
          durationSec,
          9,
          42,
          true,
          1,
          true,
        ],
        fn_index: 4, // /text_to_video endpoint in Lightricks/ltx-video-distilled
        session_hash: sessionHash,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });

    if (!joinRes.ok) {
      const txt = await joinRes.text().catch(() => '');
      if (joinRes.status === 429 || detectQuotaError(txt)) {
        return {
          ok: false,
          errorCode: 'QUOTA_LIMIT',
          error:
            'Quota gratuit quotidien ZeroGPU atteint pour la vidéo IA (2 min/24 h en anonyme, 5 min/24 h avec HF_TOKEN gratuit sans carte bancaire).',
        };
      }
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: `Le moteur vidéo IA gratuit LTX-Video est indisponible (HTTP ${joinRes.status}).`,
      };
    }

    const qRes = await fetch(
      `${LTX_VIDEO_ORIGIN}/gradio_api/queue/data?session_hash=${encodeURIComponent(sessionHash)}`,
      {
        method: 'GET',
        headers: { Accept: 'text/event-stream', ...authHeaders },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    if (!qRes.ok) {
      return {
        ok: false,
        errorCode: qRes.status === 429 ? 'QUOTA_LIMIT' : 'SERVICE_ERROR',
        error:
          qRes.status === 429
            ? 'Quota gratuit quotidien ZeroGPU atteint pour la vidéo IA.'
            : `Traitement vidéo IA interrompu (HTTP ${qRes.status}).`,
      };
    }

    const sseBody = await qRes.text();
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
            'Quota gratuit quotidien ZeroGPU atteint sur ce réseau pour la vidéo IA (2 min/24 h en anonyme, 5 min/24 h avec HF_TOKEN gratuit sans carte bancaire).',
        };
      }
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'Le moteur gratuit LTX-Video n’a pas pu générer la vidéo pour le moment.',
      };
    }

    const dataArr = Array.isArray(completed.output?.data) ? completed.output.data : [];
    const outputUrl = resolveTrustedFileUrl(dataArr[0]);
    if (!outputUrl) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'Aucun fichier MP4 valide retourné par LTX-Video.',
      };
    }

    const vidRes = await fetch(outputUrl, {
      method: 'GET',
      headers: authHeaders,
      redirect: 'error',
      signal: AbortSignal.timeout(25_000),
    });

    if (!vidRes.ok) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: `Téléchargement du fichier MP4 impossible (HTTP ${vidRes.status}).`,
      };
    }

    const buf = new Uint8Array(await vidRes.arrayBuffer());
    if (buf.byteLength < 10_000 || !hasMp4Header(buf)) {
      return {
        ok: false,
        errorCode: 'SERVICE_ERROR',
        error: 'Le fichier vidéo reçu ne possède pas un en-tête MP4 valide.',
      };
    }

    return {
      ok: true,
      buffer: buf,
      mimeType: 'video/mp4',
      width: dims.width,
      height: dims.height,
      durationSec,
      bytes: buf.byteLength,
      provider: LTX_PROVIDER_LABEL,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = msg.toLowerCase().includes('timeout') || msg.toLowerCase().includes('abort');
    return {
      ok: false,
      errorCode: isTimeout ? 'TIMEOUT' : 'SERVICE_ERROR',
      error: isTimeout
        ? 'Le moteur gratuit LTX-Video a dépassé le délai d’attente. Réessayez plus tard.'
        : 'Impossible de joindre le moteur gratuit LTX-Video pour le moment.',
    };
  }
}
