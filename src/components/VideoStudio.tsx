import { useState } from 'react';
import { Clapperboard, Film, Scissors } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { QuickVideoPanel } from './video/QuickVideoPanel';
import { TextToVideoModule } from './video/TextToVideoModule';
import { VideoEditorModule } from './video/VideoEditorModule';
import type { AppLanguage, VideoAspectRatio, VideoStudioTab } from '../types';

interface VideoStudioProps {
  defaultLanguage: AppLanguage;
}

const STUDIO_TABS: Array<{
  id: VideoStudioTab;
  label: string;
  shortLabel: string;
  icon: typeof Film;
}> = [
  { id: 'studio', label: 'STUDIO VIDÉO', shortLabel: 'Studio', icon: Film },
  { id: 'text', label: 'Scènes africaines', shortLabel: 'Scènes', icon: Clapperboard },
  { id: 'editor', label: 'Montage gratuit', shortLabel: 'Montage', icon: Scissors },
];

export function VideoStudio({ defaultLanguage }: VideoStudioProps) {
  const [activeTab, setActiveTab] = useState<VideoStudioTab>('studio');
  const [aspectRatio, setAspectRatio] = useState<VideoAspectRatio>('9:16');
  const [incomingPhoto, setIncomingPhoto] = useState<{
    url: string;
    name: string;
    titleText: string;
    nonce: number;
  } | null>(null);

  const handleOpenEditor = (payload?: {
    url: string;
    name: string;
    titleText: string;
    aspectRatio: VideoAspectRatio;
  }) => {
    if (payload) {
      setAspectRatio(payload.aspectRatio);
      setIncomingPhoto({
        url: payload.url,
        name: payload.name,
        titleText: payload.titleText,
        nonce: Date.now(),
      });
    }
    setActiveTab('editor');
  };

  return (
    <div className="flex-1 overflow-y-auto scrollbar-midnight px-3 sm:px-6 py-4 sm:py-5 pb-safe">
      <div className="max-w-6xl mx-auto space-y-5 pb-8">
        {/* Studio header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/8 pb-4">
          <div className="flex items-center gap-3">
            <BrandMark size="md" />
            <div>
              <h1 className="font-display font-bold text-lg sm:text-2xl text-white tracking-tight">
                STUDIO VIDÉO
              </h1>
              <p className="text-xs text-slate-300 mt-0.5">
                Sans API payante · Formats 9:16, 16:9 et 1:1 · Adapté Android
              </p>
            </div>
          </div>

          {/* 3-tab switcher */}
          <nav
            aria-label="Sections du Studio vidéo"
            className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#0A1429] border border-white/8 w-full sm:w-auto"
          >
            {STUDIO_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`min-h-[42px] px-2.5 sm:px-3.5 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-[#2563EB] text-white'
                      : 'text-slate-300 hover:text-white hover:bg-white/5'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="sm:hidden">{tab.shortLabel}</span>
                  <span className="hidden sm:inline">{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Active module */}
        {activeTab === 'studio' && (
          <QuickVideoPanel
            defaultLanguage={defaultLanguage}
            aspectRatio={aspectRatio}
            onAspectRatioChange={setAspectRatio}
            onOpenEditor={handleOpenEditor}
          />
        )}

        {activeTab === 'text' && (
          <TextToVideoModule
            defaultLanguage={defaultLanguage}
            aspectRatio={aspectRatio}
            onAspectRatioChange={setAspectRatio}
          />
        )}

        {activeTab === 'editor' && (
          <VideoEditorModule
            aspectRatio={aspectRatio}
            onAspectRatioChange={setAspectRatio}
            incomingPhoto={incomingPhoto}
          />
        )}

        {/* Creator signature */}
        <p className="text-center text-xs text-slate-400 pt-2">
          BLANCH NET IA — Créé par{' '}
          <span className="text-white font-semibold">Ingénieur BLANCHARD MPUTU</span>
        </p>
      </div>
    </div>
  );
}
