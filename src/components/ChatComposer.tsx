import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import {
  ArrowUp,
  FileAudio,
  FileText,
  Film,
  Loader2,
  Mic,
  Paperclip,
  Square,
  X,
} from 'lucide-react';
import {
  LANGUAGE_OPTIONS,
  type AppLanguage,
  type InputMethod,
  type MessageAttachment,
} from '../types';
import { blobToBase64, getSupportedRecordingMimeType, transcribeAudioBlob } from '../lib/audio';
import { createId } from '../lib/storage';

export interface SelectedAttachment extends MessageAttachment {
  rawFile?: File;
}

interface ChatComposerProps {
  language: AppLanguage;
  onLanguageChange: (lang: AppLanguage) => void;
  isStreaming: boolean;
  onSendMessage: (
    content: string,
    inputMethod: InputMethod,
    overrideLanguage?: AppLanguage,
    attachment?: SelectedAttachment
  ) => void;
  onStopStreaming: () => void;
  onVoiceError: (message: string) => void;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MEDIA_BYTES = 24 * 1024 * 1024;
const MAX_TEXT_BYTES = 1 * 1024 * 1024;

async function prepareImageAttachment(file: File): Promise<SelectedAttachment> {
  const allowed = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const mime = allowed.has(file.type) ? file.type : 'image/jpeg';

  // Keep original JPG/PNG/WebP untouched up to 2.2 MB so faces & details stay crisp.
  // Only resize very large phone photos with high-quality smoothing & Q=0.94.
  if (file.size > 2_200_000 || !allowed.has(file.type)) {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image illisible.'));
        el.src = objectUrl;
      });
      const maxDim = 2560;
      let w = img.width;
      let h = img.height;
      if (w > maxDim || h > maxDim) {
        const scale = maxDim / Math.max(w, h);
        w = Math.round(w * scale);
        h = Math.round(h * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas indisponible.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.94);
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
      return {
        id: createId('att'),
        kind: 'image',
        name: file.name,
        mimeType: 'image/jpeg',
        sizeBytes: Math.round((base64.length * 3) / 4),
        previewUrl: dataUrl,
        dataBase64: base64,
        rawFile: file,
      };
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  const base64 = await blobToBase64(file);
  const dataUrl = `data:${mime};base64,${base64}`;
  return {
    id: createId('att'),
    kind: 'image',
    name: file.name,
    mimeType: mime,
    sizeBytes: file.size,
    previewUrl: dataUrl,
    dataBase64: base64,
    rawFile: file,
  };
}

export function ChatComposer({
  language,
  onLanguageChange,
  isStreaming,
  onSendMessage,
  onStopStreaming,
  onVoiceError,
}: ChatComposerProps) {
  const [text, setText] = useState('');
  const [attachment, setAttachment] = useState<SelectedAttachment | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const cancelRecordingRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  // Auto-resize textarea smoothly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 152)}px`;
  }, [text]);

  // Cleanup recorder on unmount
  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Safety watchdog so transcription can never permanently lock the send button
  useEffect(() => {
    if (!isTranscribing) return;
    const watchdog = window.setTimeout(() => {
      setIsTranscribing(false);
    }, 40_000);
    return () => window.clearTimeout(watchdog);
  }, [isTranscribing]);

  const stopTimer = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const cleanupStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  const clearAttachment = () => {
    if (attachment?.previewUrl && attachment.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(attachment.previewUrl);
    }
    setAttachment(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setLoadingFile(true);
    try {
      const mime = (file.type || '').toLowerCase();
      const lowerName = file.name.toLowerCase();

      if (mime.startsWith('image/')) {
        if (file.size > MAX_IMAGE_BYTES) {
          onVoiceError('Image trop volumineuse (maximum 10 Mo).');
          return;
        }
        const prepared = await prepareImageAttachment(file);
        clearAttachment();
        setAttachment(prepared);
        return;
      }

      if (mime.startsWith('audio/')) {
        if (file.size > MAX_MEDIA_BYTES) {
          onVoiceError('Fichier audio trop volumineux (maximum 24 Mo).');
          return;
        }
        clearAttachment();
        setAttachment({
          id: createId('att'),
          kind: 'audio',
          name: file.name,
          mimeType: mime || 'audio/mpeg',
          sizeBytes: file.size,
          previewUrl: URL.createObjectURL(file),
          rawFile: file,
        });
        return;
      }

      if (mime.startsWith('video/')) {
        if (file.size > MAX_MEDIA_BYTES) {
          onVoiceError('Fichier vidéo trop volumineux (maximum 24 Mo).');
          return;
        }
        clearAttachment();
        setAttachment({
          id: createId('att'),
          kind: 'video',
          name: file.name,
          mimeType: mime || 'video/mp4',
          sizeBytes: file.size,
          previewUrl: URL.createObjectURL(file),
          rawFile: file,
        });
        return;
      }

      if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) {
        const maxPdfBytes = 4 * 1024 * 1024;
        if (file.size > maxPdfBytes) {
          onVoiceError('Document PDF trop volumineux (maximum 4 Mo).');
          return;
        }
        const base64 = await blobToBase64(file);
        clearAttachment();
        setAttachment({
          id: createId('att'),
          kind: 'file',
          name: file.name,
          mimeType: 'application/pdf',
          sizeBytes: file.size,
          dataBase64: base64,
          rawFile: file,
        });
        return;
      }

      if (
        mime.startsWith('text/') ||
        lowerName.endsWith('.txt') ||
        lowerName.endsWith('.md') ||
        lowerName.endsWith('.csv') ||
        lowerName.endsWith('.json')
      ) {
        if (file.size > MAX_TEXT_BYTES) {
          onVoiceError('Fichier texte trop volumineux (maximum 1 Mo).');
          return;
        }
        const content = (await file.text()).slice(0, 24_000);
        clearAttachment();
        setAttachment({
          id: createId('att'),
          kind: 'file',
          name: file.name,
          mimeType: mime || 'text/plain',
          sizeBytes: file.size,
          textContent: content,
        });
        return;
      }

      onVoiceError(
        'Format non pris en charge. Choisissez une photo, un PDF, un audio, une vidéo ou un fichier texte (.txt, .md, .csv, .json).'
      );
    } catch (err) {
      onVoiceError(err instanceof Error ? err.message : 'Impossible de joindre ce fichier.');
    } finally {
      setLoadingFile(false);
    }
  };

  const startRecording = async () => {
    if (isStreaming || isTranscribing) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onVoiceError('Le microphone n’est pas pris en charge sur ce navigateur.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      cancelRecordingRef.current = false;

      const mimeType = getSupportedRecordingMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = async () => {
        stopTimer();
        cleanupStream();
        setIsRecording(false);
        setRecordSeconds(0);

        if (cancelRecordingRef.current) {
          chunksRef.current = [];
          return;
        }

        const blobType = recorder.mimeType || mimeType || 'audio/webm';
        const audioBlob = new Blob(chunksRef.current, { type: blobType });
        chunksRef.current = [];

        if (audioBlob.size < 400) {
          onVoiceError('Enregistrement trop court. Parlez un peu plus longtemps.');
          return;
        }

        setIsTranscribing(true);
        try {
          const transcript = await transcribeAudioBlob(audioBlob, language);
          if (transcript.trim()) {
            onSendMessage(transcript.trim(), 'voice');
          }
        } catch (err) {
          onVoiceError(
            err instanceof Error
              ? err.message
              : 'Impossible de transcrire votre message vocal.'
          );
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start();
      setIsRecording(true);
      setRecordSeconds(0);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => {
          if (s >= 44) {
            mediaRecorderRef.current?.stop();
            return s;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      cleanupStream();
      setIsRecording(false);
      onVoiceError(
        'Accès au microphone refusé. Autorisez le microphone dans les paramètres du navigateur.'
      );
    }
  };

  const stopRecordingAndSend = () => {
    cancelRecordingRef.current = false;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const cancelRecording = () => {
    cancelRecordingRef.current = true;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      stopTimer();
      cleanupStream();
      setIsRecording(false);
      setRecordSeconds(0);
    }
  };

  const handleSubmit = () => {
    const trimmed = text.trim();
    if ((!trimmed && !attachment) || isStreaming || isTranscribing || loadingFile) return;

    const currentAttachment = attachment ?? undefined;
    const defaultPrompt = currentAttachment
      ? currentAttachment.kind === 'image'
        ? 'Analyse cette image en détail et explique ce que tu vois.'
        : currentAttachment.kind === 'audio'
          ? 'Écoute et transcris ce fichier audio, puis réponds brièvement.'
          : currentAttachment.kind === 'video'
            ? `J’ai joint la vidéo « ${currentAttachment.name} ».`
            : `Analyse et résume le fichier joint « ${currentAttachment.name} ».`
      : '';

    setText('');
    setAttachment(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
    onSendMessage(trimmed || defaultPrompt, 'text', undefined, currentAttachment);
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      const isTouch = window.matchMedia?.('(pointer: coarse)').matches;
      if (!isTouch) {
        e.preventDefault();
        handleSubmit();
      }
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const currentLangObj = LANGUAGE_OPTIONS.find((l) => l.id === language) ?? LANGUAGE_OPTIONS[0];
  const canSend = (text.trim().length > 0 || Boolean(attachment)) && !isTranscribing && !loadingFile;

  return (
    <div className="shrink-0 composer-dock-bg pt-2 px-3 sm:px-6 pb-safe">
      <div className="max-w-3xl mx-auto space-y-2">
        {/* Compact unobtrusive language bar */}
        <div className="flex items-center justify-between gap-2 px-1">
          <div
            role="group"
            aria-label="Choisir la langue"
            className="inline-flex items-center gap-0.5"
          >
            {LANGUAGE_OPTIONS.map((opt) => {
              const active = opt.id === language;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onLanguageChange(opt.id)}
                  className={`min-h-[30px] px-2.5 rounded-full text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[var(--accent-tint)] text-[var(--text-accent)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)]'
                  }`}
                  title={opt.hint}
                >
                  <span className="sm:hidden">{opt.shortLabel}</span>
                  <span className="hidden sm:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          <span className="hidden sm:inline text-[11px] text-[var(--text-muted)] truncate">
            {currentLangObj.hint}
          </span>
        </div>

        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,application/pdf,audio/*,video/*,.txt,.md,.csv,.json"
          onChange={(e) => void handleFileChange(e)}
          className="sr-only"
          aria-hidden="true"
        />

        {/* Selected attachment preview chip */}
        {attachment && (
          <div className="flex items-center gap-2.5 px-3 py-2 rounded-2xl bg-[var(--bg-surface-elevated)] border border-[var(--border-accent)] max-w-full">
            {attachment.kind === 'image' && attachment.previewUrl ? (
              <img
                src={attachment.previewUrl}
                alt={attachment.name}
                className="w-11 h-11 rounded-lg object-cover border border-[var(--border-subtle)] shrink-0"
              />
            ) : (
              <div className="w-10 h-10 rounded-lg bg-[var(--accent-tint)] text-[var(--text-accent)] flex items-center justify-center shrink-0">
                {attachment.kind === 'audio' ? (
                  <FileAudio className="w-5 h-5" />
                ) : attachment.kind === 'video' ? (
                  <Film className="w-5 h-5" />
                ) : (
                  <FileText className="w-5 h-5" />
                )}
              </div>
            )}

            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[var(--text-strong)] truncate">
                {attachment.name}
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                {attachment.kind === 'image'
                  ? 'Photo prête'
                  : attachment.kind === 'audio'
                    ? 'Audio prêt'
                    : attachment.kind === 'video'
                      ? 'Vidéo prête'
                      : attachment.mimeType === 'application/pdf'
                        ? 'Document PDF prêt'
                        : 'Fichier texte prêt'}
              </p>
            </div>

            <button
              type="button"
              onClick={clearAttachment}
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors shrink-0"
              aria-label="Retirer la pièce jointe"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Main composer dock (ChatGPT-style floating rounded pill) */}
        {isRecording ? (
          <div className="flex items-center justify-between gap-3 px-4 py-2.5 min-h-[58px] rounded-3xl bg-[var(--bg-surface-elevated)] border border-[var(--border-accent-strong)] glow-blue-subtle">
            <button
              type="button"
              onClick={cancelRecording}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors shrink-0"
              aria-label="Annuler l’enregistrement"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 min-w-0">
              <div className="flex items-end gap-[3px] h-5" aria-hidden="true">
                <span className="w-[3px] h-full rounded-full bg-[#38BDF8] animate-wave-1" />
                <span className="w-[3px] h-full rounded-full bg-[#2563EB] animate-wave-2" />
                <span className="w-[3px] h-full rounded-full bg-[#38BDF8] animate-wave-3" />
                <span className="w-[3px] h-full rounded-full bg-[#2563EB] animate-wave-1" />
              </div>
              <span className="text-sm font-medium text-[var(--text-strong)] whitespace-nowrap">
                Écoute en cours
              </span>
              <span className="text-xs font-mono text-[var(--text-accent)] tabular-nums">
                {formatTimer(recordSeconds)}
              </span>
            </div>

            <button
              type="button"
              onClick={stopRecordingAndSend}
              className="min-h-[44px] px-4 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 glow-blue"
              aria-label="Envoyer le message vocal"
            >
              <ArrowUp className="w-4 h-4" />
              <span>Envoyer</span>
            </button>
          </div>
        ) : (
          <div className="flex items-end gap-1.5 p-1.5 sm:p-2 rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-accent)] focus-within:border-[var(--border-accent-strong)] transition-colors glow-blue-subtle">
            {/* Attach photo / file / audio / video button */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming || isTranscribing || loadingFile}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-[var(--text-accent)] hover:bg-[var(--hover-ghost)] transition-colors shrink-0 disabled:opacity-40"
              aria-label="Joindre une photo ou un fichier"
              title="Joindre une photo, audio, vidéo ou texte"
            >
              {loadingFile ? (
                <Loader2 className="w-5 h-5 animate-spin text-[var(--text-accent)]" />
              ) : (
                <Paperclip className="w-5 h-5" />
              )}
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isTranscribing}
              placeholder={
                isTranscribing
                  ? 'Transcription de votre voix...'
                  : language === 'ln'
                    ? 'Koma motuna na BLANCH IA...'
                    : language === 'kg'
                      ? 'Sonika kiuvu na BLANCH IA...'
                      : 'Écrivez un message à BLANCH IA...'
              }
              className="flex-1 min-h-[44px] max-h-[152px] py-2.5 px-1.5 bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none focus:outline-none leading-relaxed scrollbar-midnight"
              aria-label="Écrivez un message à BLANCH IA"
            />

            {/* Voice mic button */}
            <button
              type="button"
              onClick={startRecording}
              disabled={isStreaming || isTranscribing}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full text-[var(--text-accent)] hover:bg-[var(--hover-ghost)] transition-colors shrink-0 disabled:opacity-40"
              aria-label="Parler avec le microphone"
              title="Parler avec le microphone"
            >
              {isTranscribing ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Mic className="w-5 h-5" />
              )}
            </button>

            {/* Send or Stop button */}
            {isStreaming ? (
              <button
                type="button"
                onClick={onStopStreaming}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-[var(--text-strong)] text-[var(--bg-canvas)] hover:opacity-90 transition-opacity shrink-0"
                aria-label="Arrêter la réponse"
                title="Arrêter la réponse"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!canSend}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[var(--bg-surface-hover)] disabled:text-[var(--text-muted)] text-white transition-all shrink-0"
                aria-label="Envoyer le message"
                title="Envoyer"
              >
                <ArrowUp className="w-5 h-5" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
