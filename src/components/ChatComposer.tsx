import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Loader2, Mic, Square, X } from 'lucide-react';
import { LANGUAGE_OPTIONS, type AppLanguage, type InputMethod } from '../types';
import { getSupportedRecordingMimeType, transcribeAudioBlob } from '../lib/audio';

interface ChatComposerProps {
  language: AppLanguage;
  onLanguageChange: (lang: AppLanguage) => void;
  isStreaming: boolean;
  onSendMessage: (content: string, inputMethod: InputMethod) => void;
  onStopStreaming: () => void;
  onVoiceError: (message: string) => void;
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
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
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
            // Auto stop before server audio size cap (~45s)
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
    if (!trimmed || isStreaming || isTranscribing) return;
    setText('');
    onSendMessage(trimmed, 'text');
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      // Allow Enter-to-send on desktop keyboards; mobile keeps soft-key ergonomics smooth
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

  return (
    <div className="shrink-0 bg-gradient-to-t from-[#060D1F] via-[#060D1F]/95 to-transparent pt-2 px-3 sm:px-6 pb-safe">
      <div className="max-w-3xl mx-auto space-y-2">
        {/* Compact language selector bar */}
        <div className="flex items-center justify-between gap-2 px-1">
          <div
            role="group"
            aria-label="Choisir la langue"
            className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#0A1429] border border-white/6"
          >
            {LANGUAGE_OPTIONS.map((opt) => {
              const active = opt.id === language;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onLanguageChange(opt.id)}
                  className={`min-h-[32px] px-2.5 sm:px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#2563EB] text-white'
                      : 'text-slate-300 hover:text-white hover:bg-white/6'
                  }`}
                  title={opt.hint}
                >
                  <span className="sm:hidden">{opt.shortLabel}</span>
                  <span className="hidden sm:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          <span className="hidden sm:inline text-[11px] text-slate-400 truncate">
            {currentLangObj.hint}
          </span>
        </div>

        {/* Main composer dock */}
        {isRecording ? (
          <div className="flex items-center justify-between gap-3 px-4 py-3 min-h-[60px] rounded-2xl bg-[#0D1A33] border border-[#38BDF8]/50 glow-blue-subtle">
            <button
              type="button"
              onClick={cancelRecording}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-300 hover:text-white hover:bg-white/8 transition-colors shrink-0"
              aria-label="Annuler l’enregistrement"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 min-w-0">
              <div className="flex items-end gap-[3px] h-5" aria-hidden="true">
                <span className="w-[3px] h-full rounded-full bg-[#38BDF8] animate-wave-1" />
                <span className="w-[3px] h-full rounded-full bg-[#60A5FA] animate-wave-2" />
                <span className="w-[3px] h-full rounded-full bg-[#38BDF8] animate-wave-3" />
                <span className="w-[3px] h-full rounded-full bg-[#60A5FA] animate-wave-1" />
              </div>
              <span className="text-sm font-medium text-white whitespace-nowrap">
                Écoute en cours
              </span>
              <span className="text-xs font-mono text-[#7DD3FC] tabular-nums">
                {formatTimer(recordSeconds)}
              </span>
            </div>

            <button
              type="button"
              onClick={stopRecordingAndSend}
              className="min-h-[44px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 glow-blue"
              aria-label="Envoyer le message vocal"
            >
              <ArrowUp className="w-4 h-4" />
              <span>Envoyer</span>
            </button>
          </div>
        ) : (
          <div className="flex items-end gap-2 p-2 rounded-2xl bg-[#0A1429] border border-[#38BDF8]/22 focus-within:border-[#38BDF8]/55 transition-colors glow-blue-subtle">
            <button
              type="button"
              onClick={startRecording}
              disabled={isStreaming || isTranscribing}
              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#38BDF8] hover:text-white hover:bg-[#16294F] transition-colors shrink-0 disabled:opacity-40"
              aria-label="Parler avec le microphone"
              title="Parler avec le microphone"
            >
              {isTranscribing ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Mic className="w-5 h-5" />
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
                    ? 'Koma motuna na yo awa...'
                    : language === 'kg'
                      ? 'Sonika kiuvu na nge awa...'
                      : 'Écrivez votre question à BLANCH NET IA...'
              }
              className="flex-1 min-h-[44px] max-h-[152px] py-2.5 px-1.5 bg-transparent text-[15px] text-white placeholder:text-slate-400 resize-none focus:outline-none leading-relaxed scrollbar-midnight"
              aria-label="Zone de saisie de la question"
            />

            {isStreaming ? (
              <button
                type="button"
                onClick={onStopStreaming}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-white text-[#060D1F] hover:bg-slate-200 transition-colors shrink-0"
                aria-label="Arrêter la réponse"
                title="Arrêter la réponse"
              >
                <Square className="w-4 h-4 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={!text.trim() || isTranscribing}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[#16294F] disabled:text-slate-500 text-white transition-all shrink-0"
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
