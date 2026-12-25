import { inspectImageBytes, type ImageQualityTier } from './imageMeta.ts';
import {
  AUDIO_COST_ESTIMATES_USD,
  CHAT_COST_ESTIMATES_USD,
  OPENAI_MODELS,
  authorizeAndReservePaidCall,
  cleanSecretEnv,
  estimateImageCostUsd,
  readBudgetConfig,
  refundReservedPaidCall,
  type OpenAiImageQuality,
  type OpenAiImageSize,
  type OpenAiImageVariant,
} from './budgetGuard.ts';

/**
 * Connecteur officiel OpenAI REST (exclusivement côté serveur).
 *
 * Aucun secret n’est jamais renvoyé au navigateur.
 * Chaque méthode passe OBLIGATOIREMENT par authorizeAndReservePaidCall() :
 * tant que BLANCH_ENABLE_PAID_ENGINES !== 'true' et BLANCH_MAX_BUDGET_USD <= 0,
 * ZÉRO requête réseau n’est envoyée vers api.openai.com.
 */

const OPENAI_API_BASE = 'https://api.openai.com/v1';

export function resolveOpenAiImageModel(variant?: string): string {
  return variant === 'flare' ? OPENAI_MODELS.imageFast : OPENAI_MODELS.imagePrimary;
}

export function normalizeOpenAiQuality(raw?: unknown): OpenAiImageQuality {
  if (raw === 'low' || raw === 'high') return raw;
  return 'medium';
}

export function normalizeOpenAiSize(raw?: unknown): OpenAiImageSize {
  if (raw === '1024x1536' || raw === '1536x1024') return raw;
  return '1024x1024';
}

export interface OpenAiImageResult {
  ok: boolean;
  httpStatus: number;
  base64?: string;
  mimeType?: string;
  width?: number;
  height?: number;
  bytes?: number;
  qualityTier?: ImageQualityTier;
  qualityLabel?: string;
  model?: string;
  estimatedCostUsd: number;
  remainingBudgetUsd?: number;
  errorCode?: string;
  error?: string;
}

export async function generateOpenAiImage(params: {
  prompt: string;
  variant?: OpenAiImageVariant;
  quality?: OpenAiImageQuality;
  size?: OpenAiImageSize;
  confirmPaid?: boolean;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<OpenAiImageResult> {
  const env = params.env ?? process.env;
  const quality = normalizeOpenAiQuality(params.quality);
  const size = normalizeOpenAiSize(params.size);
  const model = resolveOpenAiImageModel(params.variant);
  const estimatedCostUsd = estimateImageCostUsd(quality, false);

  const gate = authorizeAndReservePaidCall({
    kind: 'openai_image_generate',
    estimatedCostUsd,
    confirmPaid: params.confirmPaid,
    env,
  });

  if (!gate.allowed) {
    return {
      ok: false,
      httpStatus: gate.httpStatus,
      model,
      estimatedCostUsd,
      errorCode: gate.errorCode,
      error: gate.error,
    };
  }

  const apiKey = cleanSecretEnv(env.OPENAI_API_KEY);
  try {
    const res = await fetch(`${OPENAI_API_BASE}/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt: params.prompt.trim().slice(0, 3200),
        size,
        quality,
        response_format: 'b64_json',
      }),
      signal: AbortSignal.timeout(params.timeoutMs ?? 60_000),
    });

    if (!res.ok) {
      refundReservedPaidCall(gate.estimatedCostUsd);
      return {
        ok: false,
        httpStatus: res.status === 429 ? 429 : 502,
        model,
        estimatedCostUsd,
        errorCode: `OPENAI_HTTP_${res.status}`,
        error: `OpenAI (${model}) a renvoyé une erreur (HTTP ${res.status}). Aucune dépense comptabilisée.`,
      };
    }

    const json = (await res.json()) as { data?: Array<{ b64_json?: string }> };
    const b64 = json.data?.[0]?.b64_json;
    if (!b64) {
      refundReservedPaidCall(gate.estimatedCostUsd);
      return {
        ok: false,
        httpStatus: 502,
        model,
        estimatedCostUsd,
        errorCode: 'OPENAI_EMPTY_IMAGE',
        error: 'OpenAI n’a retourné aucune donnée image valide.',
      };
    }

    const buf = Buffer.from(b64, 'base64');
    const info = inspectImageBytes(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), 'image/png');
    return {
      ok: true,
      httpStatus: 200,
      base64: b64,
      mimeType: 'image/png',
      width: info?.width,
      height: info?.height,
      bytes: buf.byteLength,
      qualityTier: info?.qualityTier,
      qualityLabel: info?.qualityLabel,
      model,
      estimatedCostUsd: gate.estimatedCostUsd,
      remainingBudgetUsd: gate.remainingAfterUsd,
    };
  } catch {
    refundReservedPaidCall(gate.estimatedCostUsd);
    return {
      ok: false,
      httpStatus: 504,
      model,
      estimatedCostUsd,
      errorCode: 'OPENAI_NETWORK_ERROR',
      error: 'Connexion interrompue avec OpenAI Images. Réservation budgétaire remboursée.',
    };
  }
}

export async function editOpenAiImage(params: {
  imageBytes: Uint8Array;
  mimeType: string;
  fileName?: string;
  prompt: string;
  variant?: OpenAiImageVariant;
  quality?: OpenAiImageQuality;
  size?: OpenAiImageSize;
  confirmPaid?: boolean;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<OpenAiImageResult> {
  const env = params.env ?? process.env;
  const quality = normalizeOpenAiQuality(params.quality);
  const size = normalizeOpenAiSize(params.size);
  const model = resolveOpenAiImageModel(params.variant);
  const estimatedCostUsd = estimateImageCostUsd(quality, true);

  const gate = authorizeAndReservePaidCall({
    kind: 'openai_image_edit',
    estimatedCostUsd,
    confirmPaid: params.confirmPaid,
    env,
  });

  if (!gate.allowed) {
    return {
      ok: false,
      httpStatus: gate.httpStatus,
      model,
      estimatedCostUsd,
      errorCode: gate.errorCode,
      error: gate.error,
    };
  }

  const apiKey = cleanSecretEnv(env.OPENAI_API_KEY);
  try {
    // Note: GPT Image 2.6 preserves facial & reference identity natively.
    // Do NOT pass deprecated `input_fidelity` parameter.
    const form = new FormData();
    const safeBytes = new Uint8Array(params.imageBytes.byteLength);
    safeBytes.set(params.imageBytes);
    const ext = params.mimeType.includes('png') ? 'png' : params.mimeType.includes('webp') ? 'webp' : 'jpg';
    form.append('model', model);
    form.append('prompt', params.prompt.trim().slice(0, 3200));
    form.append('size', size);
    form.append('quality', quality);
    form.append('response_format', 'b64_json');
    form.append('image', new Blob([safeBytes], { type: params.mimeType }), params.fileName || `photo.${ext}`);

    const res = await fetch(`${OPENAI_API_BASE}/images/edits`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(params.timeoutMs ?? 60_000),
    });

    if (!res.ok) {
      refundReservedPaidCall(gate.estimatedCostUsd);
      return {
        ok: false,
        httpStatus: res.status === 429 ? 429 : 502,
        model,
        estimatedCostUsd,
        errorCode: `OPENAI_HTTP_${res.status}`,
        error: `OpenAI (${model}) a renvoyé une erreur lors de la retouche (HTTP ${res.status}).`,
      };
    }

    const json = (await res.json()) as { data?: Array<{ b64_json?: string }> };
    const b64 = json.data?.[0]?.b64_json;
    if (!b64) {
      refundReservedPaidCall(gate.estimatedCostUsd);
      return {
        ok: false,
        httpStatus: 502,
        model,
        estimatedCostUsd,
        errorCode: 'OPENAI_EMPTY_IMAGE',
        error: 'OpenAI n’a retourné aucune image retouchée valide.',
      };
    }

    const buf = Buffer.from(b64, 'base64');
    const info = inspectImageBytes(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), 'image/png');
    return {
      ok: true,
      httpStatus: 200,
      base64: b64,
      mimeType: 'image/png',
      width: info?.width,
      height: info?.height,
      bytes: buf.byteLength,
      qualityTier: info?.qualityTier,
      qualityLabel: info?.qualityLabel,
      model,
      estimatedCostUsd: gate.estimatedCostUsd,
      remainingBudgetUsd: gate.remainingAfterUsd,
    };
  } catch {
    refundReservedPaidCall(gate.estimatedCostUsd);
    return {
      ok: false,
      httpStatus: 504,
      model,
      estimatedCostUsd,
      errorCode: 'OPENAI_NETWORK_ERROR',
      error: 'Connexion interrompue avec OpenAI Edits. Réservation budgétaire remboursée.',
    };
  }
}

export async function runOpenAiChatCompletion(params: {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  confirmPaid?: boolean;
  env?: NodeJS.ProcessEnv;
}) {
  const env = params.env ?? process.env;
  const cfg = readBudgetConfig(env);
  const estimatedCostUsd = CHAT_COST_ESTIMATES_USD.typicalTurnEstimate;
  const gate = authorizeAndReservePaidCall({
    kind: 'openai_chat',
    estimatedCostUsd,
    confirmPaid: params.confirmPaid,
    env,
  });
  if (!gate.allowed) {
    return { ok: false as const, httpStatus: gate.httpStatus, errorCode: gate.errorCode, error: gate.error };
  }

  const apiKey = cleanSecretEnv(env.OPENAI_API_KEY);
  try {
    const res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.chatModel,
        messages: params.messages,
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      refundReservedPaidCall(gate.estimatedCostUsd);
      return {
        ok: false as const,
        httpStatus: res.status === 429 ? 429 : 502,
        errorCode: `OPENAI_HTTP_${res.status}`,
        error: `OpenAI Chat (${cfg.chatModel}) a échoué (HTTP ${res.status}).`,
      };
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = json.choices?.[0]?.message?.content?.trim() || '';
    if (!text) {
      refundReservedPaidCall(gate.estimatedCostUsd);
      return { ok: false as const, httpStatus: 502, errorCode: 'EMPTY_RESPONSE', error: 'Réponse vide OpenAI.' };
    }
    return { ok: true as const, model: cfg.chatModel, text, remainingBudgetUsd: gate.remainingAfterUsd };
  } catch {
    refundReservedPaidCall(gate.estimatedCostUsd);
    return { ok: false as const, httpStatus: 504, errorCode: 'OPENAI_NETWORK_ERROR', error: 'Connexion OpenAI interrompue.' };
  }
}

export async function transcribeWithOpenAi(params: {
  audioBytes: Uint8Array;
  mimeType: string;
  language?: string;
  estimatedMinutes?: number;
  confirmPaid?: boolean;
  env?: NodeJS.ProcessEnv;
}) {
  const env = params.env ?? process.env;
  const mins = Math.max(0.25, Math.min(10, params.estimatedMinutes ?? 0.5));
  const estimatedCostUsd = Math.round(mins * AUDIO_COST_ESTIMATES_USD.sttPerMinute * 10_000) / 10_000;
  const gate = authorizeAndReservePaidCall({
    kind: 'openai_stt',
    estimatedCostUsd,
    confirmPaid: params.confirmPaid,
    env,
  });
  if (!gate.allowed) {
    return { ok: false as const, httpStatus: gate.httpStatus, errorCode: gate.errorCode, error: gate.error };
  }

  const apiKey = cleanSecretEnv(env.OPENAI_API_KEY);
  try {
    const form = new FormData();
    const safeBytes = new Uint8Array(params.audioBytes.byteLength);
    safeBytes.set(params.audioBytes);
    const ext = params.mimeType.includes('mp4') ? 'm4a' : params.mimeType.includes('wav') ? 'wav' : 'webm';
    form.append('model', OPENAI_MODELS.stt);
    form.append('file', new Blob([safeBytes], { type: params.mimeType }), `audio.${ext}`);
    if (params.language && ['fr', 'en'].includes(params.language)) {
      form.append('language', params.language);
    }

    const res = await fetch(`${OPENAI_API_BASE}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) {
      refundReservedPaidCall(gate.estimatedCostUsd);
      return {
        ok: false as const,
        httpStatus: res.status === 429 ? 429 : 502,
        errorCode: `OPENAI_HTTP_${res.status}`,
        error: `OpenAI Transcription (${OPENAI_MODELS.stt}) a échoué (HTTP ${res.status}).`,
      };
    }
    const json = (await res.json()) as { text?: string };
    return { ok: true as const, model: OPENAI_MODELS.stt, text: (json.text || '').trim() };
  } catch {
    refundReservedPaidCall(gate.estimatedCostUsd);
    return { ok: false as const, httpStatus: 504, errorCode: 'OPENAI_NETWORK_ERROR', error: 'Connexion OpenAI interrompue.' };
  }
}

export function getOpenAiTtsReadiness(env: NodeJS.ProcessEnv = process.env) {
  const cfg = readBudgetConfig(env);
  return {
    model: OPENAI_MODELS.tts,
    configured: cfg.openaiKeyConfigured,
    enabled: cfg.paidEnginesEnabled && cfg.maxBudgetUsd > 0,
    estimatedClipUsd: AUDIO_COST_ESTIMATES_USD.ttsTypicalClipEstimate,
    note: 'TTS OpenAI (`gpt-realtime-2.1-mini`) préparé et verrouillé à 0 USD (audio gratuit Gemini actif en attendant).',
  };
}
