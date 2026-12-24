import { BrandMark } from './BrandMark';
import { SUGGESTED_PROMPTS, type AppLanguage, type ThemeMode } from '../types';

interface WelcomeScreenProps {
  theme: ThemeMode;
  onSelectPrompt: (prompt: string, language: AppLanguage) => void;
}

const HERO_BACKDROP = '/src/assets/images/hero_midnight_mesh_1798055997530.jpg';

export function WelcomeScreen({ theme, onSelectPrompt }: WelcomeScreenProps) {
  return (
    <div className="relative flex-1 flex flex-col items-center justify-center px-5 py-6 sm:px-8 overflow-y-auto scrollbar-midnight">
      {theme === 'dark' && (
        <>
          <img
            src={HERO_BACKDROP}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none select-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none"
            style={{ background: 'var(--bg-hero-overlay)' }}
          />
        </>
      )}

      <div className="relative z-10 w-full max-w-2xl mx-auto flex flex-col items-center text-center">
        <BrandMark size="lg" className="mb-4" />

        <h1 className="font-display font-bold text-[var(--text-strong)] tracking-tight text-[clamp(1.5rem,3.4vw,2.2rem)] leading-tight mb-2">
          Comment puis-je vous aider ?
        </h1>

        <p className="text-xs sm:text-sm text-[var(--text-muted)] max-w-md leading-relaxed mb-7">
          BLANCH IA · Français, Lingala &amp; Kikongo · Créé par Ingénieur BLANCHARD MPUTU
        </p>

        {/* Minimal ChatGPT-style quick prompts — no dashboard cards */}
        <div className="w-full max-w-xl flex flex-wrap items-center justify-center gap-2">
          {SUGGESTED_PROMPTS.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => onSelectPrompt(item.prompt, item.language)}
              className="min-h-[40px] px-3.5 py-2 rounded-2xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-accent)] text-xs sm:text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-strong)] transition-colors text-left"
            >
              {item.title}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
