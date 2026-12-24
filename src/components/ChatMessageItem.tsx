import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, Mic, Square, Volume2, Loader2 } from 'lucide-react';
import { BrandMark } from './BrandMark';
import type { ChatMessage } from '../types';

interface ChatMessageItemProps {
  message: ChatMessage;
  isStreaming?: boolean;
  isSpeaking?: boolean;
  isLoadingAudio?: boolean;
  onToggleSpeak: (message: ChatMessage) => void;
}

function formatTime(epochMs: number): string {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(epochMs));
  } catch {
    return '';
  }
}

function isSafeUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

export function ChatMessageItem({
  message,
  isStreaming = false,
  isSpeaking = false,
  isLoadingAudio = false,
  onToggleSpeak,
}: ChatMessageItemProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard API unavailable
    }
  };

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] sm:max-w-[78%] md:max-w-[70%] space-y-1.5">
          <div className="rounded-2xl rounded-tr-md bg-gradient-to-br from-[#2563EB] to-[#1D4ED8] text-white px-4 py-3 text-[15px] leading-relaxed shadow-sm border border-[#60A5FA]/30 whitespace-pre-wrap break-words">
            {message.content}
          </div>
          <div className="flex items-center justify-end gap-2 pr-1 text-[11px] text-slate-400 tabular-nums">
            {message.inputMethod === 'voice' && (
              <span className="inline-flex items-center gap-1 text-[#7DD3FC]">
                <Mic className="w-3 h-3" aria-hidden="true" />
                Audio
              </span>
            )}
            <span>{formatTime(message.createdAt)}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-3 sm:gap-3.5">
      <BrandMark size="sm" className="mt-0.5" />

      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-display font-semibold text-white">BLANCH NET IA</span>
          {!isStreaming && (
            <>
              <span aria-hidden="true" className="text-slate-600">·</span>
              <span className="text-slate-400 tabular-nums">{formatTime(message.createdAt)}</span>
            </>
          )}
        </div>

        <div className="rounded-2xl rounded-tl-md bg-[#0B152B] border border-[#38BDF8]/14 px-4 py-3.5 sm:px-5 sm:py-4">
          {message.content ? (
            <div className="ai-prose">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: ({ href, children }) =>
                    isSafeUrl(href) ? (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {children}
                      </a>
                    ) : (
                      <span>{children}</span>
                    ),
                }}
              >
                {message.content}
              </ReactMarkdown>
              {isStreaming && (
                <span
                  aria-hidden="true"
                  className="inline-block w-2 h-4 ml-1 align-middle bg-[#38BDF8] rounded-[2px] animate-pulse"
                />
              )}
            </div>
          ) : isStreaming ? (
            <div className="flex items-center gap-2 py-1 text-sm text-slate-300">
              <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin" />
              <span>Réflexion en cours...</span>
            </div>
          ) : (
            <p className="text-sm text-slate-400">
              Aucune réponse reçue. Veuillez réessayer.
            </p>
          )}
        </div>

        {/* Action controls for completed assistant message */}
        {!isStreaming && message.content && (
          <div className="flex items-center gap-1 pt-0.5">
            <button
              type="button"
              onClick={() => onToggleSpeak(message)}
              disabled={isLoadingAudio}
              className={`min-h-[38px] px-3 rounded-lg inline-flex items-center gap-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                isSpeaking
                  ? 'bg-[#2563EB]/25 text-[#7DD3FC] border border-[#38BDF8]/40'
                  : 'text-slate-300 hover:text-white hover:bg-white/6 border border-transparent'
              }`}
              aria-label={isSpeaking ? 'Arrêter la lecture' : 'Lire la réponse à haute voix'}
            >
              {isLoadingAudio ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
                  <span>Préparation...</span>
                </>
              ) : isSpeaking ? (
                <>
                  <span className="inline-flex items-end gap-[2px] h-3" aria-hidden="true">
                    <span className="w-[2px] h-full bg-[#38BDF8] rounded-full animate-wave-1" />
                    <span className="w-[2px] h-full bg-[#38BDF8] rounded-full animate-wave-2" />
                    <span className="w-[2px] h-full bg-[#38BDF8] rounded-full animate-wave-3" />
                  </span>
                  <Square className="w-3 h-3 fill-current" />
                  <span>Arrêter</span>
                </>
              ) : (
                <>
                  <Volume2 className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Lire</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[38px] px-3 rounded-lg inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white hover:bg-white/6 transition-colors whitespace-nowrap"
              aria-label="Copier la réponse"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span className="text-[#7DD3FC]">Copié</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>Copier</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
