import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  Copy,
  Languages,
  Loader2,
  Mic,
  Monitor,
  Plus,
  Smartphone,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { getSupportedRecordingMimeType, transcribeAudioBlob } from '../../lib/audio';
import { createId } from '../../lib/storage';
import {
  AFRICAN_SETTINGS,
  LANGUAGE_OPTIONS,
  VIDEO_GENRES,
  VIDEO_STYLES,
  type AfricanSetting,
  type AppLanguage,
  type VideoAspectRatio,
  type VideoGenre,
  type VideoScene,
  type VideoStyle,
} from '../../types';
import { FreeServicesBar } from './FreeServicesBar';

interface TextToVideoModuleProps {
  defaultLanguage: AppLanguage;
  aspectRatio: VideoAspectRatio;
  onAspectRatioChange: (ratio: VideoAspectRatio) => void;
}

const SCENES_KEY = 'blanchard_ai_african_scenes_v1';

const AFRICAN_EXAMPLES: Array<{
  title: string;
  setting: AfricanSetting;
  genre: VideoGenre;
  style: VideoStyle;
  characters: string;
  prompt: string;
}> = [
  {
    title: 'Marché animé de Kinshasa',
    setting: 'marche',
    genre: 'comique',
    style: 'realistic',
    characters: 'Une vendeuse souriante en pagne wax orange et un jeune client hésitant',
    prompt: 'Une négociation pleine d’humour et de sourires autour d’un étal de mangues fraîches le matin.',
  },
  {
    title: 'Famille au village (3D)',
    setting: 'village',
    genre: 'educative',
    style: '3d',
    characters: 'Un grand-père sage et deux petits-enfants curieux assis sous un grand manguier',
    prompt: 'Le grand-père raconte une histoire morale captivante pendant que les enfants écoutent avec émerveillement.',
  },
  {
    title: 'Rentrée scolaire joyeuse',
    setting: 'ecole',
    genre: 'educative',
    style: 'realistic',
    characters: 'Un enseignant attentif et des élèves en uniforme bleu et blanc',
    prompt: 'Les élèves lèvent la main avec enthousiasme dans une salle de classe lumineuse baignée de soleil matinal.',
  },
  {
    title: 'Soirée romantique en ville',
    setting: 'ville',
    genre: 'romantique',
    style: 'realistic',
    characters: 'Un jeune couple africain élégant marchant au coucher du soleil',
    prompt: 'Ils rient ensemble le long d’une avenue illuminée de lumières dorées, ambiance douce et cinématographique.',
  },
];

function loadScenes(): VideoScene[] {
  try {
    const raw = localStorage.getItem(SCENES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function TextToVideoModule({
  defaultLanguage,
  aspectRatio,
  onAspectRatioChange,
}: TextToVideoModuleProps) {
  const [language, setLanguage] = useState<AppLanguage>(defaultLanguage);
  const [style, setStyle] = useState<VideoStyle>('realistic');
  const [setting, setSetting] = useState<AfricanSetting>('village');
  const [genre, setGenre] = useState<VideoGenre>('dramatique');
  const [characters, setCharacters] = useState('');
  const [sceneText, setSceneText] = useState('');
  const [englishPrompt, setEnglishPrompt] = useState('');

  const [scenes, setScenes] = useState<VideoScene[]>(() => loadScenes());
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    try {
      localStorage.setItem(SCENES_KEY, JSON.stringify(scenes.slice(0, 25)));
    } catch {
      // Ignore
    }
  }, [scenes]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const applyExample = (ex: (typeof AFRICAN_EXAMPLES)[number]) => {
    setSetting(ex.setting);
    setGenre(ex.genre);
    setStyle(ex.style);
    setCharacters(ex.characters);
    setSceneText(ex.prompt);
    setEnglishPrompt('');
    setErrorMsg(null);
  };

  const startDictation = async () => {
    if (isRecording || isTranscribing) return;
    setErrorMsg(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone indisponible sur ce navigateur.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mime = getSupportedRecordingMimeType();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      recorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setIsRecording(false);
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || mime || 'audio/webm' });
        chunksRef.current = [];
        if (blob.size < 400) return;
        setIsTranscribing(true);
        try {
          const text = await transcribeAudioBlob(blob, language);
          setSceneText((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Erreur de transcription.');
        } finally {
          setIsTranscribing(false);
        }
      };
      rec.start();
      setIsRecording(true);
    } catch {
      setErrorMsg('Autorisez le microphone pour dicter votre scène.');
    }
  };

  const stopDictation = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handleGeneratePrompt = async () => {
    if (!sceneText.trim()) {
      setErrorMsg('Décrivez d’abord la scène africaine que vous souhaitez créer.');
      return;
    }
    setErrorMsg(null);
    setIsTranslating(true);
    try {
      const res = await fetch('/api/video/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: sceneText.trim(),
          language,
          aspectRatio,
          mode: 'text',
          style,
          setting,
          genre,
          characters: characters.trim(),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        englishPrompt?: string;
        error?: string;
      };
      if (!res.ok || !data.englishPrompt) {
        throw new Error(data.error || 'Échec de l’optimisation de la scène.');
      }
      setEnglishPrompt(data.englishPrompt);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Impossible d’optimiser le prompt.');
    } finally {
      setIsTranslating(false);
    }
  };

  const handleCopyPrompt = async () => {
    if (!englishPrompt.trim()) return;
    try {
      await navigator.clipboard.writeText(englishPrompt.trim());
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      // Ignore
    }
  };

  const handleSaveScene = () => {
    if (!sceneText.trim()) {
      setErrorMsg('Ajoutez une description avant d’enregistrer la scène.');
      return;
    }
    const nextScene: VideoScene = {
      id: createId('af_scene'),
      order: scenes.length + 1,
      promptOriginal: sceneText.trim(),
      promptEnglish: englishPrompt.trim(),
      language,
      mode: 'text',
      aspectRatio,
      durationSec: 6,
      resolution: '720p',
      style,
      setting,
      genre,
      createdAt: Date.now(),
    };
    setScenes((prev) => [nextScene, ...prev]);
  };

  const handleLoadScene = (scene: VideoScene) => {
    setSceneText(scene.promptOriginal);
    setEnglishPrompt(scene.promptEnglish);
    if (scene.style) setStyle(scene.style);
    if (scene.setting) setSetting(scene.setting);
    if (scene.genre) setGenre(scene.genre);
    onAspectRatioChange(scene.aspectRatio);
  };

  const handleDeleteScene = (id: string) => {
    setScenes((prev) => prev.filter((s) => s.id !== id));
  };

  return (
    <div className="space-y-5">
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl bg-rose-950/60 border border-rose-400/35 px-4 py-3 flex items-start justify-between gap-2.5 text-xs sm:text-sm text-rose-100"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-rose-200 hover:bg-rose-500/20"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Quick African scene inspiration */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {AFRICAN_EXAMPLES.map((ex) => (
          <button
            key={ex.title}
            type="button"
            onClick={() => applyExample(ex)}
            className="p-3 rounded-xl bg-[#0A1429] hover:bg-[#0E1B36] border border-[#38BDF8]/15 hover:border-[#38BDF8]/40 text-left transition-colors flex items-center justify-between gap-2 min-h-[52px]"
          >
            <span className="text-xs font-medium text-white line-clamp-2">{ex.title}</span>
            <ArrowUpRight className="w-4 h-4 text-[#38BDF8] shrink-0" />
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: African Scene Composer */}
        <div className="lg:col-span-6 space-y-4">
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-4">
            {/* Style: Realistic vs 3D */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-200">
                Style des personnages africains
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                {VIDEO_STYLES.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStyle(opt.id)}
                    className={`min-h-[52px] px-3 py-2 rounded-xl border text-left transition-colors ${
                      style === opt.id
                        ? 'bg-[#16294F] border-[#38BDF8] text-white'
                        : 'bg-[#060D1F] border-white/10 text-slate-300'
                    }`}
                  >
                    <p className="text-xs sm:text-sm font-semibold">{opt.label}</p>
                    <p className="text-[11px] text-slate-400">{opt.hint}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Setting: 6 African locations */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-200">
                Lieu / décor africain
              </span>
              <div className="grid grid-cols-3 gap-2">
                {AFRICAN_SETTINGS.map((loc) => (
                  <button
                    key={loc.id}
                    type="button"
                    onClick={() => setSetting(loc.id)}
                    className={`min-h-[42px] px-2.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                      setting === loc.id
                        ? 'bg-[#2563EB] border-[#38BDF8]/60 text-white'
                        : 'bg-[#060D1F] border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {loc.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Genre / Tone */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-200">
                Ambiance de la vidéo
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {VIDEO_GENRES.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => setGenre(g.id)}
                    className={`min-h-[40px] px-2.5 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                      genre === g.id
                        ? 'bg-[#2563EB] border-[#38BDF8]/60 text-white'
                        : 'bg-[#060D1F] border-white/10 text-slate-300 hover:text-white'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Format 9:16, 16:9, 1:1 */}
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => onAspectRatioChange('9:16')}
                className={`min-h-[44px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  aspectRatio === '9:16'
                    ? 'bg-[#16294F] border-[#38BDF8] text-white'
                    : 'bg-[#060D1F] border-white/10 text-slate-300'
                }`}
              >
                <Smartphone className="w-4 h-4 text-[#38BDF8] shrink-0" />
                <span>9:16</span>
              </button>
              <button
                type="button"
                onClick={() => onAspectRatioChange('16:9')}
                className={`min-h-[44px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  aspectRatio === '16:9'
                    ? 'bg-[#16294F] border-[#38BDF8] text-white'
                    : 'bg-[#060D1F] border-white/10 text-slate-300'
                }`}
              >
                <Monitor className="w-4 h-4 text-[#38BDF8] shrink-0" />
                <span>16:9</span>
              </button>
              <button
                type="button"
                onClick={() => onAspectRatioChange('1:1')}
                className={`min-h-[44px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap ${
                  aspectRatio === '1:1'
                    ? 'bg-[#16294F] border-[#38BDF8] text-white'
                    : 'bg-[#060D1F] border-white/10 text-slate-300'
                }`}
              >
                <Square className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>1:1</span>
              </button>
            </div>

            {/* Optional characters detail */}
            <div className="space-y-1.5">
              <label htmlFor="af-characters" className="block text-xs font-medium text-slate-300">
                Détails des personnages (optionnel)
              </label>
              <input
                id="af-characters"
                type="text"
                value={characters}
                onChange={(e) => setCharacters(e.target.value)}
                placeholder="Ex : maman en pagne wax bleu, papa en chemise blanche..."
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#060D1F] border border-white/10 focus:border-[#38BDF8]/60 text-xs sm:text-sm text-white placeholder:text-slate-500 focus:outline-none"
              />
            </div>

            {/* Scene description + language */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="af-scene-desc" className="text-xs font-semibold text-white">
                  Description de la scène (FR / LN / KG)
                </label>
                <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#060D1F] border border-white/6">
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLanguage(opt.id)}
                      className={`min-h-[26px] px-2 rounded-md text-[11px] font-medium ${
                        language === opt.id ? 'bg-[#2563EB] text-white' : 'text-slate-300'
                      }`}
                    >
                      {opt.shortLabel}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                id="af-scene-desc"
                rows={4}
                value={sceneText}
                onChange={(e) => setSceneText(e.target.value)}
                placeholder="Décrivez l’action, les émotions et ce qui se passe dans votre scène africaine..."
                className="w-full rounded-xl bg-[#060D1F] border border-white/10 focus:border-[#38BDF8]/60 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 focus:outline-none leading-relaxed"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={isRecording ? stopDictation : () => void startDictation()}
                disabled={isTranscribing}
                className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap ${
                  isRecording
                    ? 'bg-rose-600/25 border-rose-400 text-rose-100 animate-mic-ring'
                    : 'bg-[#0E1B36] hover:bg-[#16294F] border-white/10 text-white'
                }`}
              >
                {isTranscribing ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
                ) : isRecording ? (
                  <Square className="w-3.5 h-3.5 fill-current" />
                ) : (
                  <Mic className="w-4 h-4 text-[#38BDF8]" />
                )}
                <span>{isRecording ? 'Arrêter' : isTranscribing ? 'Transcription...' : 'Dicter'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleGeneratePrompt()}
                disabled={isTranslating || !sceneText.trim()}
                className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
              >
                {isTranslating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Languages className="w-4 h-4" />
                )}
                <span>Créer le prompt vidéo (EN)</span>
              </button>
            </div>

            {englishPrompt && (
              <div className="pt-2 border-t border-white/6 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#7DD3FC]">
                    Prompt cinématique africain prêt (EN)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopyPrompt()}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#0E1B36] hover:bg-[#16294F] text-[11px] font-medium text-white inline-flex items-center gap-1"
                    >
                      {copiedPrompt ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#38BDF8]" />
                          <span>Copié</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-[#38BDF8]" />
                          <span>Copier</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveScene}
                      className="min-h-[32px] px-2.5 rounded-lg bg-[#0E1B36] hover:bg-[#16294F] text-[11px] font-medium text-white inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5 text-[#38BDF8]" />
                      <span>Sauver</span>
                    </button>
                  </div>
                </div>
                <textarea
                  rows={4}
                  value={englishPrompt}
                  onChange={(e) => setEnglishPrompt(e.target.value)}
                  className="w-full rounded-xl bg-[#060D1F] border border-[#38BDF8]/25 px-3 py-2 text-xs text-slate-100 focus:outline-none leading-relaxed"
                />
              </div>
            )}
          </div>
        </div>

        {/* Right: Free external AI engines + saved scenes */}
        <div className="lg:col-span-6 space-y-5">
          <FreeServicesBar mode="text" englishPrompt={englishPrompt || sceneText} />

          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-display font-semibold text-sm text-white">
                Mes scènes enregistrées
              </h3>
              <span className="text-xs text-[#7DD3FC] tabular-nums">
                {scenes.length}
              </span>
            </div>

            {scenes.length === 0 ? (
              <p className="text-xs text-slate-400 leading-relaxed">
                Sauvegardez vos scènes pour préparer une histoire complète (village, marché, école, église, famille) puis assemblez les MP4 dans le Montage gratuit.
              </p>
            ) : (
              <ul className="space-y-2 max-h-[260px] overflow-y-auto scrollbar-midnight pr-1">
                {scenes.map((sc) => (
                  <li
                    key={sc.id}
                    className="p-3 rounded-xl bg-[#060D1F] border border-white/8 flex items-start justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => handleLoadScene(sc)}
                      className="text-left min-w-0 flex-1 space-y-1"
                    >
                      <p className="text-[11px] text-[#7DD3FC] capitalize">
                        {sc.setting || 'scène'} · {sc.genre || 'libre'} · {sc.style === '3d' ? '3D' : 'Réaliste'} · {sc.aspectRatio}
                      </p>
                      <p className="text-xs text-slate-200 line-clamp-2 leading-relaxed">
                        {sc.promptOriginal}
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteScene(sc.id)}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 shrink-0"
                      aria-label="Supprimer cette scène"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
