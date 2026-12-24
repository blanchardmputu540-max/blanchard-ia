import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { SUGGESTED_PROMPTS, type AppLanguage } from '../types';

interface WelcomeScreenProps {
  onSelectPrompt: (prompt: string, language: AppLanguage) => void;
}

const HERO_BACKDROP = '/src/assets/images/hero_midnight_mesh_1798055997530.jpg';

export function WelcomeScreen({ onSelectPrompt }: WelcomeScreenProps) {
  const [bgError, setBgError] = useState(false);

  return (
    <div className="relative flex-1 flex flex-col items-center justify-center px-5 py-10 md:px-10 overflow-hidden">
      {/* Subtle architectural midnight backdrop */}
      {!bgError && (
        <>
          <img
            src={HERO_BACKDROP}
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            onError={() => setBgError(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-35 pointer-events-none select-none"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-b from-[#060D1F]/80 via-[#060D1F]/65 to-[#060D1F] pointer-events-none"
          />
        </>
      )}

      <div className="relative z-10 w-full max-w-2xl mx-auto flex flex-col items-center text-center">
        <BrandMark size="lg" className="mb-5" />

        <h1 className="font-display font-bold text-white tracking-tight text-[clamp(1.75rem,3.6vw,2.75rem)] leading-[1.12] [text-wrap:balance] mb-3">
          BLANCH NET IA
        </h1>

        <p className="text-sm sm:text-base text-slate-300 max-w-md leading-relaxed mb-2">
          Votre assistant intelligent prêt à vous répondre par texte et par voix.
        </p>

        <div className="flex items-center justify-center gap-2 text-xs text-[#7DD3FC] font-medium mb-2">
          <span>Français</span>
          <span aria-hidden="true" className="text-slate-500">·</span>
          <span>Lingala</span>
          <span aria-hidden="true" className="text-slate-500">·</span>
          <span>Kikongo</span>
        </div>

        <p className="text-xs text-slate-400 mb-9">
          Créé par <span className="text-slate-200 font-semibold">Ingénieur BLANCHARD MPUTU</span>
        </p>

        {/* Suggested starter prompts */}
        <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-3 text-left">
          {SUGGESTED_PROMPTS.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => onSelectPrompt(item.prompt, item.language)}
              className="group min-h-[76px] p-4 rounded-2xl bg-[#0A1429]/85 hover:bg-[#0E1B36] border border-[#38BDF8]/15 hover:border-[#38BDF8]/40 transition-all text-left flex flex-col justify-between gap-2 backdrop-blur-sm"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[#38BDF8]">
                  {item.languageLabel}
                </span>
                <ArrowUpRight className="w-4 h-4 text-slate-500 group-hover:text-[#38BDF8] transition-colors shrink-0" />
              </div>
              <p className="text-sm font-medium text-white leading-snug">
                {item.title}
              </p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
