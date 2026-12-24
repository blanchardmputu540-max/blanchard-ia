import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  ImagePlus,
  Languages,
  Loader2,
  Mic,
  Monitor,
  Scissors,
  Smartphone,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getSupportedRecordingMimeType, transcribeAudioBlob } from '../../lib/audio';
import { LANGUAGE_OPTIONS, type AppLanguage, type VideoAspectRatio } from '../../types';
import { FreeServicesBar } from './FreeServicesBar';

interface PhotoToVideoModuleProps {
  defaultLanguage: AppLanguage;
  aspectRatio: VideoAspectRatio;
  onAspectRatioChange: (ratio: VideoAspectRatio) => void;
  onSendPhotoToEditor: (payload: { url: string; name: string; titleText: string; aspectRatio: VideoAspectRatio }) => void;
}

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

export function PhotoToVideoModule({
  defaultLanguage,
  aspectRatio,
  onAspectRatioChange,
  onSendPhotoToEditor,
}: PhotoToVideoModuleProps) {
  const [language, setLanguage] = useState<AppLanguage>(defaultLanguage);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState<string>('');
  const [motionText, setMotionText] = useState('');
  const [englishPrompt, setEnglishPrompt] = useState('');

  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const handlePhotoPick = (e: ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    const file = e.target.files?.[0];
    if (!file) return;

    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setErrorMsg('Format non supporté. Choisissez une photo JPG, PNG ou WebP.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setErrorMsg('Cette photo dépasse 12 Mo. Choisissez une photo plus légère.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPhotoUrl(reader.result);
        setPhotoName(file.name);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRemovePhoto = () => {
    setPhotoUrl(null);
    setPhotoName('');
    if (fileInputRef.current) fileInputRef.current.value = '';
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
          setMotionText((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de la transcription.');
        } finally {
          setIsTranscribing(false);
        }
      };
      rec.start();
      setIsRecording(true);
    } catch {
      setErrorMsg('Autorisez le microphone pour dicter le mouvement souhaité.');
    }
  };

  const stopDictation = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handleTranslate = async () => {
    if (!motionText.trim()) {
      setErrorMsg('Décrivez d’abord le mouvement souhaité pour animer la photo.');
      return;
    }
    setErrorMsg(null);
    setIsTranslating(true);
    try {
      const res = await fetch('/api/video/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: motionText.trim(),
          language,
          aspectRatio,
          mode: 'image',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        englishPrompt?: string;
        error?: string;
      };
      if (!res.ok || !data.englishPrompt) {
        throw new Error(data.error || 'Échec de la traduction.');
      }
      setEnglishPrompt(data.englishPrompt);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Impossible d’optimiser la description.');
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Photo picker & motion prompt */}
        <div className="lg:col-span-6 space-y-5">
          {/* Step 1: Import photo */}
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display font-semibold text-sm sm:text-base text-white">
                1. Importer une photo du téléphone
              </h2>
              {photoUrl && (
                <button
                  type="button"
                  onClick={handleRemovePhoto}
                  className="min-h-[36px] px-2.5 rounded-lg text-xs text-rose-300 hover:bg-rose-500/15 inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Retirer</span>
                </button>
              )}
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handlePhotoPick}
              className="hidden"
            />

            {photoUrl ? (
              <div className="space-y-3">
                <div
                  className={`relative mx-auto overflow-hidden rounded-xl border border-[#38BDF8]/30 bg-[#040914] ${
                    aspectRatio === '9:16'
                      ? 'max-w-[240px] aspect-[9/16]'
                      : aspectRatio === '1:1'
                        ? 'max-w-[280px] aspect-square'
                        : 'w-full aspect-video'
                  }`}
                >
                  <img
                    src={photoUrl}
                    alt="Photo importée à animer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-400 truncate max-w-[200px]">
                    {photoName || 'Photo sélectionnée'}
                  </span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[42px] px-3.5 rounded-xl bg-[#0E1B36] hover:bg-[#16294F] border border-white/10 text-xs font-medium text-white inline-flex items-center gap-2"
                  >
                    <Upload className="w-4 h-4 text-[#38BDF8]" />
                    <span>Changer la photo</span>
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full min-h-[168px] rounded-xl border border-dashed border-[#38BDF8]/35 hover:border-[#38BDF8]/70 bg-[#060D1F] hover:bg-[#0D1A33] transition-colors flex flex-col items-center justify-center gap-2.5 px-4 text-center"
              >
                <ImagePlus className="w-8 h-8 text-[#38BDF8]" />
                <span className="text-sm font-semibold text-white">
                  Choisir une photo depuis la galerie
                </span>
                <span className="text-xs text-slate-400">
                  JPG, PNG ou WebP · Adapté Android et Tecno Pop 10
                </span>
              </button>
            )}

            {/* Format selector */}
            <div className="grid grid-cols-3 gap-2 pt-1">
              <button
                type="button"
                onClick={() => onAspectRatioChange('9:16')}
                className={`min-h-[46px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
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
                className={`min-h-[46px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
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
                className={`min-h-[46px] px-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  aspectRatio === '1:1'
                    ? 'bg-[#16294F] border-[#38BDF8] text-white'
                    : 'bg-[#060D1F] border-white/10 text-slate-300'
                }`}
              >
                <Square className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>1:1</span>
              </button>
            </div>
          </div>

          {/* Step 2: Motion prompt */}
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display font-semibold text-sm sm:text-base text-white">
                2. Décrire le mouvement souhaité
              </h2>
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#060D1F] border border-white/6">
                {LANGUAGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setLanguage(opt.id)}
                    className={`min-h-[28px] px-2 rounded-md text-[11px] font-medium transition-colors ${
                      language === opt.id ? 'bg-[#2563EB] text-white' : 'text-slate-300'
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              rows={3}
              value={motionText}
              onChange={(e) => setMotionText(e.target.value)}
              placeholder={
                language === 'ln'
                  ? 'Ndakisa : Muntu oyo asekaka malembe, kamera ezali kopusana pene...'
                  : language === 'kg'
                    ? 'Mbandu : Muntu ke seka malembe, kamera ke pusana pene...'
                    : 'Exemple : La personne sourit doucement et tourne la tête vers la caméra, léger vent dans les vêtements, zoom cinéma lent...'
              }
              className="w-full rounded-xl bg-[#060D1F] border border-white/10 focus:border-[#38BDF8]/60 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-400 focus:outline-none leading-relaxed"
            />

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
                onClick={() => void handleTranslate()}
                disabled={isTranslating || !motionText.trim()}
                className="flex-1 min-h-[44px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
              >
                {isTranslating ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Languages className="w-4 h-4" />
                )}
                <span>Optimiser en anglais</span>
              </button>
            </div>

            {englishPrompt && (
              <div className="pt-2 border-t border-white/6 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#7DD3FC]">
                    Prompt prêt pour l’IA vidéo (EN)
                  </span>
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
                </div>
                <textarea
                  rows={3}
                  value={englishPrompt}
                  onChange={(e) => setEnglishPrompt(e.target.value)}
                  className="w-full rounded-xl bg-[#060D1F] border border-[#38BDF8]/25 px-3 py-2 text-xs text-slate-100 focus:outline-none leading-relaxed"
                />
              </div>
            )}

            {/* Direct local animation option inside the free editor */}
            {photoUrl && (
              <button
                type="button"
                onClick={() =>
                  onSendPhotoToEditor({
                    url: photoUrl,
                    name: photoName || 'Photo',
                    titleText: motionText.trim().slice(0, 48),
                    aspectRatio,
                  })
                }
                className="w-full min-h-[46px] px-4 rounded-xl bg-[#0E1B36] hover:bg-[#16294F] border border-[#38BDF8]/30 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <Scissors className="w-4 h-4 text-[#38BDF8] shrink-0" />
                <span>Animer localement dans le Montage gratuit</span>
              </button>
            )}
          </div>
        </div>

        {/* Right: Real free external AI video engines */}
        <div className="lg:col-span-6 space-y-5">
          <FreeServicesBar mode="image" englishPrompt={englishPrompt || motionText} />

          <div className="rounded-2xl bg-[#0A1429] border border-white/8 p-4 space-y-2 text-xs text-slate-300 leading-relaxed">
            <p className="font-semibold text-white">Comment obtenir un véritable MP4 gratuitement ?</p>
            <ol className="list-decimal list-inside space-y-1.5 text-slate-300">
              <li>Cliquez sur <strong className="text-white">Ouvrir</strong> sur PixVerse, Kling AI ou Hailuo AI (aucune carte bancaire).</li>
              <li>Importez la même photo et collez le prompt anglais copié.</li>
              <li>Téléchargez le véritable MP4 généré par le moteur IA.</li>
              <li>Revenez dans <strong className="text-white">Montage gratuit</strong> pour assembler plusieurs clips, ajouter vos sous-titres et votre musique.</li>
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
}
