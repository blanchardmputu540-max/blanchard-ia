import { useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Check,
  Copy,
  FileAudio,
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Mic,
  Square,
  Volume2,
} from 'lucide-react';
import { BrandMark } from './BrandMark';
import { InlineMediaCard } from './InlineMediaCard';
import type { ChatMessage, InlineMediaCard as InlineMediaCardData } from '../types';

interface ChatMessageItemProps {
  message: ChatMessage;
  isStreaming?: boolean;
  isSpeaking?: boolean;
  isLoadingAudio?: boolean;
  onToggleSpeak: (message: ChatMessage) => void;
  onUpdateCard?: (messageId: string, nextCard: InlineMediaCardData) => void;
}

function CodeBlockPre({ children }: { children: ReactNode }) {
  const preRef = useRef<HTMLPreElement | null>(null);
  const [copied, setCopied] = useState(false);

  const handleCopyCode = async () => {
    const codeText = preRef.current?.innerText ?? '';
    if (!codeText.trim()) return;
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="relative group my-2.5">
      <button
        type="button"
        onClick={() => void handleCopyCode()}
        className="absolute top-2 right-2 z-10 min-h-[28px] px-2.5 rounded-lg bg-[#0A1429]/90 hover:bg-[#1E293B] border border-white/15 text-[11px] font-medium text-slate-200 inline-flex items-center gap-1 transition-colors"
        aria-label="Copier le code"
      >
        {copied ? (
          <>
            <Check className="w-3 h-3 text-[#38BDF8]" />
            <span className="text-[#38BDF8]">Copié</span>
          </>
        ) : (
          <>
            <Copy className="w-3 h-3" />
            <span>Copier</span>
          </>
        )}
      </button>
      <pre ref={preRef} className="!pr-20">
        {children}
      </pre>
    </div>
  );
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
    return (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
    );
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
  onUpdateCard,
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
        <div className="max-w-[88%] sm:max-w-[78%] md:max-w-[72%] space-y-2">
          {message.attachments && message.attachments.length > 0 && (
            <div className="flex flex-col items-end gap-2">
              {message.attachments.map((att) => {
                if (att.kind === 'image' && att.previewUrl) {
                  return (
                    <img
                      key={att.id}
                      src={att.previewUrl}
                      alt={att.name}
                      className="max-w-[260px] max-h-[260px] rounded-2xl object-cover border border-[var(--border-accent)] shadow-sm"
                    />
                  );
                }
                if (att.kind === 'audio' && att.previewUrl) {
                  return (
                    <div
                      key={att.id}
                      className="w-full max-w-[300px] p-2.5 rounded-2xl bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] space-y-1.5"
                    >
                      <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] truncate">
                        <FileAudio className="w-3.5 h-3.5 text-[var(--text-accent)] shrink-0" />
                        <span className="truncate">{att.name}</span>
                      </div>
                      <audio src={att.previewUrl} controls className="w-full h-9" />
                    </div>
                  );
                }
                if (att.kind === 'video' && att.previewUrl) {
                  return (
                    <div
                      key={att.id}
                      className="w-full max-w-[320px] rounded-2xl overflow-hidden bg-black border border-[var(--border-subtle)]"
                    >
                      <video
                        src={att.previewUrl}
                        controls
                        playsInline
                        className="w-full max-h-[260px]"
                      />
                    </div>
                  );
                }
                return (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] max-w-full"
                  >
                    {att.kind === 'image' ? (
                      <ImageIcon className="w-3.5 h-3.5 text-[var(--text-accent)] shrink-0" />
                    ) : att.kind === 'video' ? (
                      <Film className="w-3.5 h-3.5 text-[var(--text-accent)] shrink-0" />
                    ) : att.kind === 'audio' ? (
                      <FileAudio className="w-3.5 h-3.5 text-[var(--text-accent)] shrink-0" />
                    ) : (
                      <FileText className="w-3.5 h-3.5 text-[var(--text-accent)] shrink-0" />
                    )}
                    <span className="truncate">{att.name}</span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="rounded-2xl rounded-tr-md bg-gradient-to-br from-[#2563EB] to-[#1D4ED8] text-white px-4 py-3 text-[15px] leading-relaxed shadow-sm border border-[#60A5FA]/30 whitespace-pre-wrap break-words">
            {message.content}
          </div>

          <div className="flex items-center justify-end gap-2 pr-1 text-[11px] text-[var(--text-muted)] tabular-nums">
            {message.inputMethod === 'voice' && (
              <span className="inline-flex items-center gap-1 text-[var(--text-accent)]">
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
    <div className="flex items-start gap-3 sm:gap-4">
      <BrandMark size="sm" className="mt-0.5" />

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-display font-semibold text-[var(--text-strong)]">
            BLANCH IA
          </span>
          {message.intentLabel && message.intent !== 'chat' && (
            <>
              <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
              <span className="text-[var(--text-accent)] font-medium">
                {message.intentLabel}
              </span>
            </>
          )}
          {!isStreaming && (
            <>
              <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
              <span className="text-[var(--text-muted)] tabular-nums">
                {formatTime(message.createdAt)}
              </span>
            </>
          )}
        </div>

        <div className="py-0.5">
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
                  pre: ({ children }) => <CodeBlockPre>{children}</CodeBlockPre>,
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
            <div className="flex items-center gap-2 py-1 text-sm text-[var(--text-secondary)]">
              <Loader2 className="w-4 h-4 text-[var(--text-accent)] animate-spin" />
              <span>Réflexion en cours...</span>
            </div>
          ) : (
            <p className="text-sm text-[var(--text-muted)]">
              Aucune réponse reçue. Veuillez réessayer.
            </p>
          )}

          {message.inlineCard && (
            <InlineMediaCard
              card={message.inlineCard}
              onUpdateCard={
                onUpdateCard
                  ? (nextCard) => onUpdateCard(message.id, nextCard)
                  : undefined
              }
            />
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
                  ? 'bg-[var(--accent-tint)] text-[var(--text-accent)] border border-[var(--border-accent-strong)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] border border-transparent'
              }`}
              aria-label={isSpeaking ? 'Arrêter la lecture' : 'Lire la réponse à haute voix'}
            >
              {isLoadingAudio ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--text-accent)]" />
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
                  <Volume2 className="w-3.5 h-3.5 text-[var(--text-accent)]" />
                  <span>Lire</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCopy}
              className="min-h-[38px] px-3 rounded-lg inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-strong)] hover:bg-[var(--hover-ghost)] transition-colors whitespace-nowrap"
              aria-label="Copier la réponse"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--text-accent)]" />
                  <span className="text-[var(--text-accent)]">Copié</span>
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
