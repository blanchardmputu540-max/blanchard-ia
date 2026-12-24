import type { AppLanguage, VoiceName } from '../types';

const ttsCache = new Map<string, string>();
const MAX_CACHE_ENTRIES = 18;

function setCachedAudio(key: string, dataUrl: string): void {
  if (ttsCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = ttsCache.keys().next().value;
    if (firstKey) ttsCache.delete(firstKey);
  }
  ttsCache.set(key, dataUrl);
}

export function getSupportedRecordingMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      if (!base64) {
        reject(new Error('Impossible de lire l’enregistrement audio.'));
        return;
      }
      resolve(base64);
    };
    reader.onerror = () => reject(new Error('Erreur de lecture audio.'));
    reader.readAsDataURL(blob);
  });
}

export async function transcribeAudioBlob(
  blob: Blob,
  language: AppLanguage
): Promise<string> {
  const base64 = await blobToBase64(blob);
  const rawMime = (blob.type || 'audio/webm').split(';')[0].trim();

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
  let res: Response;
  try {
    res = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio: base64,
        mimeType: rawMime,
        language,
      }),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('La transcription vocale a pris trop de temps. Veuillez réessayer.');
    }
    throw new Error('Connexion interrompue pendant la transcription vocale.');
  } finally {
    window.clearTimeout(timeoutId);
  }

  const rawText = await res.text().catch(() => '');
  let data: { text?: string; error?: string } = {};
  try {
    data = rawText ? (JSON.parse(rawText) as { text?: string; error?: string }) : {};
  } catch {
    data = {};
  }

  if (!res.ok) {
    throw new Error(data.error || `Échec de la transcription vocale (HTTP ${res.status}).`);
  }
  if (!data.text) {
    throw new Error('Aucun texte détecté.');
  }
  return data.text;
}

class SpeechPlayer {
  private currentAudio: HTMLAudioElement | null = null;
  private activeId: string | null = null;
  private onStopCallback: (() => void) | null = null;

  stop(): void {
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.currentTime = 0;
      this.currentAudio.src = '';
      this.currentAudio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    this.activeId = null;
    const cb = this.onStopCallback;
    this.onStopCallback = null;
    cb?.();
  }

  getActiveId(): string | null {
    return this.activeId;
  }

  async playMessage(
    messageId: string,
    text: string,
    language: AppLanguage,
    voice: VoiceName,
    onEnded: () => void
  ): Promise<void> {
    this.stop();
    this.activeId = messageId;
    this.onStopCallback = onEnded;

    const cacheKey = `${messageId}:${voice}:${language}`;
    let dataUrl = ttsCache.get(cacheKey);

    if (!dataUrl) {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 35_000);
      let res: Response;
      try {
        res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text,
            language,
            voice,
          }),
          signal: controller.signal,
        });
      } catch {
        if (this.activeId !== messageId) return;
        if (this.tryBrowserSpeechFallback(messageId, text, language, onEnded)) {
          return;
        }
        this.stop();
        throw new Error('La lecture vocale a expiré. Veuillez réessayer.');
      } finally {
        window.clearTimeout(timeoutId);
      }

      if (this.activeId !== messageId) return;

      if (!res.ok) {
        const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
        // Fallback to native Web Speech API if server TTS is temporarily unavailable
        if (this.tryBrowserSpeechFallback(messageId, text, language, onEnded)) {
          return;
        }
        this.stop();
        throw new Error(errPayload.error || 'Lecture audio indisponible pour le moment.');
      }

      const data = (await res.json().catch(() => ({}))) as { audio?: string; mimeType?: string };
      if (!data.audio) {
        if (this.tryBrowserSpeechFallback(messageId, text, language, onEnded)) {
          return;
        }
        this.stop();
        throw new Error('Réponse audio vide.');
      }

      const mime = data.mimeType || 'audio/wav';
      dataUrl = `data:${mime};base64,${data.audio}`;
      setCachedAudio(cacheKey, dataUrl);
    }

    if (this.activeId !== messageId) return;

    const audio = new Audio(dataUrl);
    audio.preload = 'auto';
    this.currentAudio = audio;

    await new Promise<void>((resolve, reject) => {
      audio.onended = () => {
        if (this.activeId === messageId) {
          this.activeId = null;
          this.onStopCallback = null;
          this.currentAudio = null;
          onEnded();
        }
        resolve();
      };
      audio.onerror = () => {
        if (this.activeId === messageId) {
          this.stop();
        }
        reject(new Error('Impossible de lire le fichier audio.'));
      };
      audio.play().catch((err) => {
        if (this.activeId === messageId) {
          this.stop();
        }
        reject(err);
      });
    });
  }

  private tryBrowserSpeechFallback(
    messageId: string,
    text: string,
    language: AppLanguage,
    onEnded: () => void
  ): boolean {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    try {
      const cleaned = text
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*_`#>~]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned) return false;

      const utterance = new SpeechSynthesisUtterance(cleaned);
      utterance.lang = language === 'fr' ? 'fr-FR' : language === 'ln' ? 'fr-CD' : 'fr-FR';
      utterance.rate = 0.98;
      utterance.onend = () => {
        if (this.activeId === messageId) {
          this.activeId = null;
          this.onStopCallback = null;
          onEnded();
        }
      };
      utterance.onerror = () => {
        if (this.activeId === messageId) {
          this.stop();
        }
      };
      window.speechSynthesis.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }
}

export const speechPlayer = new SpeechPlayer();
