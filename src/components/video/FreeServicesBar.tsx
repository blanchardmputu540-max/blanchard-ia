import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { FREE_VIDEO_SERVICES } from '../../data/freeVideoServices';

interface FreeServicesBarProps {
  mode: 'image' | 'text';
  englishPrompt: string;
}

export function FreeServicesBar({ mode, englishPrompt }: FreeServicesBarProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const services = FREE_VIDEO_SERVICES.filter((s) =>
    mode === 'image' ? s.supportsImage : s.supportsText
  );

  const handleCopy = async (id: string) => {
    const text = englishPrompt.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-4">
      <div className="space-y-1">
        <h3 className="font-display font-semibold text-sm sm:text-base text-white">
          Moteurs IA externes gratuits (sans carte bancaire)
        </h3>
        <p className="text-xs text-slate-300 leading-relaxed">
          Ces services ne proposent pas d’API publique gratuite : copiez votre prompt optimisé, ouvrez le site officiel pour générer votre véritable fichier MP4, puis importez-le dans le <strong className="text-white">Montage gratuit</strong>.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {services.map((service) => {
          const isCopied = copiedId === service.id;
          return (
            <div
              key={service.id}
              className="rounded-xl bg-[#060D1F] border border-white/10 p-3.5 flex flex-col justify-between gap-3"
            >
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-white">{service.name}</p>
                </div>
                <p className="text-[11px] font-medium text-[#7DD3FC]">
                  {service.freeAllowance}
                </p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {service.recommendedFor}
                </p>
              </div>

              <div className="flex items-center gap-2 pt-1">
                {englishPrompt.trim() && (
                  <button
                    type="button"
                    onClick={() => void handleCopy(service.id)}
                    className="min-h-[40px] px-3 rounded-lg bg-[#0E1B36] hover:bg-[#16294F] border border-white/10 text-xs font-medium text-slate-100 inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    {isCopied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#38BDF8]" />
                        <span className="text-[#7DD3FC]">Copié</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5 text-[#38BDF8]" />
                        <span>Copier</span>
                      </>
                    )}
                  </button>
                )}

                <a
                  href={service.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 min-h-[40px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <span>Ouvrir</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                </a>
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-[11px] text-slate-400 leading-relaxed">
        Les offres gratuites évoluent selon chaque plateforme et incluent parfois un filigrane. Aucune vidéo n’est simulée dans BLANCHARD AI.
      </p>
    </div>
  );
}
