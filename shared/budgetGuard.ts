/**
 * Garde-fou budgétaire strict côté serveur pour BLANCH IA.
 *
 * Par défaut absolu :
 * - BLANCH_ENABLE_PAID_ENGINES !== 'true'  => tous les moteurs payants DÉSACTIVÉS.
 * - BLANCH_MAX_BUDGET_USD = 0              => aucune dépense autorisée.
 * - Toute opération payante exige AUSSI confirmPaid: true envoyé explicitement par l'utilisateur.
 *
 * Note d'honnêteté : ce compteur vit en mémoire serveur (remis à zéro au redémarrage
 * ou entre instances serverless). Un plafond dur côté console OpenAI (sans recharge
 * automatique) reste indispensable comme seconde barrière.
 */

export const OPENAI_MODELS = {
  imagePrimary: 'gpt-image-2.6-sunburst',
  imageFast: 'gpt-image-2.6-flare',
  chatDefault: 'gpt-6-luna',
  chatAdvanced: 'gpt-6.2-sol',
  stt: 'gpt-transcribe',
  tts: 'gpt-realtime-2.1-mini',
} as const;

export type OpenAiImageVariant = 'sunburst' | 'flare';
export type OpenAiImageQuality = 'low' | 'medium' | 'high';
export type OpenAiImageSize = '1024x1024' | '1024x1536' | '1536x1024';

export type PaidOperationKind =
  | 'openai_image_generate'
  | 'openai_image_edit'
  | 'openai_chat'
  | 'openai_stt'
  | 'openai_tts';

// Barème officiel vérifié (décembre 2026) — USD estimés
export const IMAGE_COST_ESTIMATES_USD: Record<OpenAiImageQuality, number> = {
  low: 0.025,
  medium: 0.044,
  high: 0.053,
};

export const IMAGE_EDIT_INPUT_SURCHARGE_USD = 0.008; // ~1M input image tokens = $8 -> ~1k tokens ≈ $0.008

export const CHAT_COST_ESTIMATES_USD = {
  inputPerMillion: 0.1, // gpt-6-luna
  outputPerMillion: 0.5, // gpt-6-luna
  typicalTurnEstimate: 0.0005,
};

export const AUDIO_COST_ESTIMATES_USD = {
  sttPerMinute: 0.0045, // gpt-transcribe
  ttsTypicalClipEstimate: 0.005, // gpt-realtime-2.1-mini (estimation prudente)
};

export function estimateImageCostUsd(
  quality: OpenAiImageQuality,
  isEdit = false
): number {
  const base = IMAGE_COST_ESTIMATES_USD[quality] ?? IMAGE_COST_ESTIMATES_USD.medium;
  const total = isEdit ? base + IMAGE_EDIT_INPUT_SURCHARGE_USD : base;
  return Math.round(total * 10_000) / 10_000;
}

export function cleanSecretEnv(raw: string | undefined): string {
  return (raw || '').trim().replace(/^["']|["']$/g, '').trim();
}

export function isConfiguredSecret(raw: string | undefined): boolean {
  const cleaned = cleanSecretEnv(raw);
  if (!cleaned) return false;
  const upper = cleaned.toUpperCase();
  return (
    !upper.startsWith('YOUR_') &&
    !upper.startsWith('MY_') &&
    upper !== 'UNDEFINED' &&
    upper !== 'NULL' &&
    upper !== 'REPLACE_ME'
  );
}

export interface BudgetConfig {
  paidEnginesEnabled: boolean;
  maxBudgetUsd: number;
  openaiKeyConfigured: boolean;
  chatModel: string;
}

export function readBudgetConfig(env: NodeJS.ProcessEnv = process.env): BudgetConfig {
  const enabledFlag = cleanSecretEnv(env.BLANCH_ENABLE_PAID_ENGINES).toLowerCase() === 'true';
  const rawMax = Number(cleanSecretEnv(env.BLANCH_MAX_BUDGET_USD) || '0');
  const maxBudgetUsd = Number.isFinite(rawMax) && rawMax > 0 ? Math.round(rawMax * 10_000) / 10_000 : 0;
  const customChat = cleanSecretEnv(env.OPENAI_CHAT_MODEL);
  const chatModel =
    customChat === OPENAI_MODELS.chatDefault || customChat === OPENAI_MODELS.chatAdvanced
      ? customChat
      : OPENAI_MODELS.chatDefault;

  return {
    paidEnginesEnabled: enabledFlag,
    maxBudgetUsd,
    openaiKeyConfigured: isConfiguredSecret(env.OPENAI_API_KEY),
    chatModel,
  };
}

// Compteur en mémoire côté serveur (jamais exposé avec des secrets)
let spentUsd = 0;
let blockedAttempts = 0;
let lastResetAt = new Date().toISOString();

export interface BudgetStatusSnapshot {
  paidEnginesEnabled: boolean;
  maxBudgetUsd: number;
  spentUsd: number;
  remainingUsd: number;
  openaiKeyConfigured: boolean;
  blockedAttempts: number;
  lastResetAt: string;
  models: {
    imagePrimary: string;
    imageFast: string;
    chat: string;
    stt: string;
    tts: string;
  };
  estimates: {
    imageLowUsd: number;
    imageMediumUsd: number;
    imageHighUsd: number;
    imageEditSurchargeUsd: number;
    chatTurnUsd: number;
    sttPerMinuteUsd: number;
    ttsClipUsd: number;
  };
  lockReason: string | null;
  note: string;
}

export function getBudgetStatus(env: NodeJS.ProcessEnv = process.env): BudgetStatusSnapshot {
  const cfg = readBudgetConfig(env);
  const remainingUsd = Math.max(0, Math.round((cfg.maxBudgetUsd - spentUsd) * 10_000) / 10_000);

  let lockReason: string | null = null;
  if (!cfg.paidEnginesEnabled) {
    lockReason = 'Les moteurs payants OpenAI sont désactivés par sécurité (budget actuel : 0 USD).';
  } else if (cfg.maxBudgetUsd <= 0) {
    lockReason = 'Le plafond budgétaire autorisé est fixé à 0,00 USD. Aucun appel payant n’est permis.';
  } else if (!cfg.openaiKeyConfigured) {
    lockReason = 'La clé serveur OPENAI_API_KEY n’est pas encore configurée.';
  } else if (remainingUsd <= 0) {
    lockReason = 'Le budget maximal autorisé est épuisé. Les appels payants sont bloqués.';
  }

  return {
    paidEnginesEnabled: cfg.paidEnginesEnabled,
    maxBudgetUsd: cfg.maxBudgetUsd,
    spentUsd: Math.round(spentUsd * 10_000) / 10_000,
    remainingUsd,
    openaiKeyConfigured: cfg.openaiKeyConfigured,
    blockedAttempts,
    lastResetAt,
    models: {
      imagePrimary: OPENAI_MODELS.imagePrimary,
      imageFast: OPENAI_MODELS.imageFast,
      chat: cfg.chatModel,
      stt: OPENAI_MODELS.stt,
      tts: OPENAI_MODELS.tts,
    },
    estimates: {
      imageLowUsd: IMAGE_COST_ESTIMATES_USD.low,
      imageMediumUsd: IMAGE_COST_ESTIMATES_USD.medium,
      imageHighUsd: IMAGE_COST_ESTIMATES_USD.high,
      imageEditSurchargeUsd: IMAGE_EDIT_INPUT_SURCHARGE_USD,
      chatTurnUsd: CHAT_COST_ESTIMATES_USD.typicalTurnEstimate,
      sttPerMinuteUsd: AUDIO_COST_ESTIMATES_USD.sttPerMinute,
      ttsClipUsd: AUDIO_COST_ESTIMATES_USD.ttsTypicalClipEstimate,
    },
    lockReason,
    note: 'Compteur en mémoire serveur (sans carte bancaire liée à BLANCH IA). Configurez aussi un plafond dur sans recharge automatique dans votre console OpenAI.',
  };
}

export type PaidGateResult =
  | { allowed: true; estimatedCostUsd: number; remainingAfterUsd: number }
  | {
      allowed: false;
      httpStatus: 402 | 403 | 503;
      errorCode:
        | 'PAID_ENGINES_DISABLED'
        | 'BUDGET_ZERO'
        | 'BUDGET_EXHAUSTED'
        | 'OPENAI_KEY_MISSING'
        | 'CONFIRMATION_REQUIRED';
      estimatedCostUsd: number;
      error: string;
    };

/**
 * Vérifie strictement les 5 conditions avant TOUT appel API payant.
 * Réserve le coût estimé de façon atomique pour empêcher tout dépassement concurrent.
 */
export function authorizeAndReservePaidCall(params: {
  kind: PaidOperationKind;
  estimatedCostUsd: number;
  confirmPaid?: boolean;
  env?: NodeJS.ProcessEnv;
}): PaidGateResult {
  const env = params.env ?? process.env;
  const cfg = readBudgetConfig(env);
  const cost = Math.max(0, Math.round(params.estimatedCostUsd * 10_000) / 10_000);

  if (!cfg.paidEnginesEnabled) {
    blockedAttempts += 1;
    return {
      allowed: false,
      httpStatus: 403,
      errorCode: 'PAID_ENGINES_DISABLED',
      estimatedCostUsd: cost,
      error: `Moteur OpenAI désactivé par sécurité (budget actuel : 0,00 USD). Coût estimé si activé : $${cost.toFixed(3)}. Aucun appel payant n’a été effectué.`,
    };
  }

  if (cfg.maxBudgetUsd <= 0) {
    blockedAttempts += 1;
    return {
      allowed: false,
      httpStatus: 402,
      errorCode: 'BUDGET_ZERO',
      estimatedCostUsd: cost,
      error: `Budget maximal fixé à 0,00 USD. Opération bloquée (coût estimé : $${cost.toFixed(3)}).`,
    };
  }

  if (!cfg.openaiKeyConfigured) {
    blockedAttempts += 1;
    return {
      allowed: false,
      httpStatus: 503,
      errorCode: 'OPENAI_KEY_MISSING',
      estimatedCostUsd: cost,
      error: 'La clé serveur OPENAI_API_KEY est absente. Ajoutez-la dans Settings > Secrets avant d’activer OpenAI.',
    };
  }

  if (params.confirmPaid !== true) {
    blockedAttempts += 1;
    return {
      allowed: false,
      httpStatus: 402,
      errorCode: 'CONFIRMATION_REQUIRED',
      estimatedCostUsd: cost,
      error: `Confirmation explicite requise avant cet appel payant (coût estimé : $${cost.toFixed(3)}).`,
    };
  }

  const remaining = Math.round((cfg.maxBudgetUsd - spentUsd) * 10_000) / 10_000;
  if (cost > remaining) {
    blockedAttempts += 1;
    return {
      allowed: false,
      httpStatus: 402,
      errorCode: 'BUDGET_EXHAUSTED',
      estimatedCostUsd: cost,
      error: `Budget insuffisant (restant : $${remaining.toFixed(3)}, estimé : $${cost.toFixed(3)}). Opération bloquée.`,
    };
  }

  spentUsd = Math.round((spentUsd + cost) * 10_000) / 10_000;
  return {
    allowed: true,
    estimatedCostUsd: cost,
    remainingAfterUsd: Math.max(0, Math.round((cfg.maxBudgetUsd - spentUsd) * 10_000) / 10_000),
  };
}

/** Rembourse une réservation si l’appel OpenAI échoue avant facturation. */
export function refundReservedPaidCall(reservedUsd: number): void {
  if (!Number.isFinite(reservedUsd) || reservedUsd <= 0) return;
  spentUsd = Math.max(0, Math.round((spentUsd - reservedUsd) * 10_000) / 10_000);
}
