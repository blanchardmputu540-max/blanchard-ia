import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Film,
  ImagePlus,
  Languages,
  Loader2,
  Mic,
  Monitor,
  Scissors,
  Smartphone,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { getSupportedRecordingMimeType, transcribeAudioBlob } from '../../lib/audio';
import { LANGUAGE_OPTIONS, type AppLanguage, type VideoAspectRatio } from '../../types';
import { FreeServicesBar } from './FreeServicesBar';

interface QuickVideoPanelProps {
  defaultLanguage: AppLanguage;
  aspectRatio: VideoAspectRatio;
  onAspectRatioChange: (ratio: VideoAspectRatio) => void;
  onOpenEditor: (payload?: {
    url: string;
    name: string;
    titleText: string;
    aspectRatio: VideoAspectRatio;
  }) => void;
}

interface VideoServiceStatus {
  connected: boolean;
  provider: string | null;
  message: string;
}

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

const FORMAT_OPTIONS: Array<{
  id: VideoAspectRatio;
  label: string;
  sub: string;
  icon: typeof Smartphone;
}> = [
  { id: '9:16', label: '9:16', sub: 'Vertical', icon: Smartphone },
  { id: '16:9', label: '16:9', sub: 'Horizontal', icon: Monitor },
  { id: '1:1', label: '1:1', sub: 'Carré', icon: Square },
];

export function QuickVideoPanel({
  defaultLanguage,
  aspectRatio,
  onAspectRatioChange,
  onOpenEditor,
}: QuickVideoPanelProps) {
  const [language, setLanguage] = useState<AppLanguage>(defaultLanguage);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoName, setPhotoName] = useState('');
  const [promptText, setPromptText] = useState('');
  const [englishPrompt, setEnglishPrompt] = useState('');

  const [serviceStatus, setServiceStatus] = useState<VideoServiceStatus>({
    connected: false,
    provider: null,
    message: 'Service vidéo non connecté',
  });
  const [isCheckingStatus, setIsCheckingStatus] = useState(true);

  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatedVideoUrl, setGeneratedVideoUrl] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      try {
        const res = await fetch('/api/video/status');
        const data = (await res.json().catch(() => null)) as VideoServiceStatus | null;
        if (!active) return;
        if (data && typeof data.connected === 'boolean') {
          setServiceStatus({
            connected: data.connected,
            provider: data.provider ?? null,
            message: data.message || 'Service vidéo non connecté',
          });
        } else {
          setServiceStatus({
            connected: false,
            provider: null,
            message: 'Service vidéo non connecté',
          });
        }
      } catch {
        if (!active) return;
        setServiceStatus({
          connected: false,
          provider: null,
          message: 'Service vidéo non connecté',
        });
      } finally {
        if (active) setIsCheckingStatus(false);
      }
    };
    void checkStatus();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (generatedVideoUrl && generatedVideoUrl.startsWith('blob:')) {
        URL.revokeObjectURL(generatedVideoUrl);
      }
    };
  }, [generatedVideoUrl]);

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
          setPromptText((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Erreur lors de la transcription.');
        } finally {
          setIsTranscribing(false);
        }
      };
      rec.start();
      setIsRecording(true);
    } catch {
      setErrorMsg('Autorisez le microphone pour dicter la description de votre vidéo.');
    }
  };

  const stopDictation = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  };

  const handleTranslate = async () => {
    if (!promptText.trim()) {
      setErrorMsg('Décrivez d’abord la vidéo souhaitée.');
      return;
    }
    setErrorMsg(null);
    setIsTranslating(true);
    try {
      const res = await fetch('/api/video/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: promptText.trim(),
          language,
          aspectRatio,
          mode: photoUrl ? 'image' : 'text',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        englishPrompt?: string;
        error?: string;
      };
      if (!res.ok || !data.englishPrompt) {
        throw new Error(data.error || 'Échec de l’optimisation en anglais.');
      }
      setEnglishPrompt(data.englishPrompt);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Impossible de traduire la description.');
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
      // Ignore clipboard failure
    }
  };

  const handleGenerateVideo = async () => {
    setErrorMsg(null);
    setStatusNotice(null);

    if (!promptText.trim() && !photoUrl) {
      setErrorMsg('Ajoutez une photo avec « ANIMER MA PHOTO » ou décrivez la vidéo souhaitée.');
      return;
    }

    setIsGenerating(true);
    try {
      const res = await fetch('/api/video/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: promptText.trim(),
          englishPrompt: englishPrompt.trim(),
          hasPhoto: Boolean(photoUrl),
          aspectRatio,
          language,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        connected?: boolean;
        videoUrl?: string;
        error?: string;
        detail?: string;
      };

      if (res.ok && data.connected && data.videoUrl) {
        setGeneratedVideoUrl(data.videoUrl);
        setStatusNotice('Vidéo générée avec succès.');
      } else {
        setGeneratedVideoUrl(null);
        setErrorMsg(data.error || 'Service vidéo non connecté');
        if (data.detail) {
          setStatusNotice(data.detail);
        }
      }
    } catch {
      setGeneratedVideoUrl(null);
      setErrorMsg('Service vidéo non connecté');
      setStatusNotice('Impossible de joindre le serveur vidéo pour le moment.');
    } finally {
      setIsGenerating(false);
    }
  };

  const previewFrameClass =
    aspectRatio === '9:16'
      ? 'max-w-[230px] aspect-[9/16]'
      : aspectRatio === '1:1'
        ? 'max-w-[290px] aspect-square'
        : 'w-full aspect-video';

  return (
    <div className="space-y-5">
      {/* Honest service connection banner */}
      <div
        role="status"
        className={`rounded-2xl px-4 py-3 border flex items-start gap-3 text-xs sm:text-sm ${
          serviceStatus.connected
            ? 'bg-[#0E1B36] border-[#38BDF8]/40 text-white'
            : 'bg-[#0A1429] border-amber-400/35 text-amber-100'
        }`}
      >
        <AlertCircle
          className={`w-4 h-4 shrink-0 mt-0.5 ${
            serviceStatus.connected ? 'text-[#38BDF8]' : 'text-amber-300'
          }`}
        />
        <div className="space-y-0.5 min-w-0">
          <p className="font-semibold text-white">
            {isCheckingStatus
              ? 'Vérification du moteur vidéo...'
              : serviceStatus.connected
                ? `Moteur vidéo connecté (${serviceStatus.provider})`
                : 'Service vidéo non connecté'}
          </p>
          {!serviceStatus.connected && !isCheckingStatus && (
            <p className="text-xs text-slate-300 leading-relaxed">
              Aucun moteur de génération vidéo IA gratuit avec API serveur sans carte bancaire n’est connecté. Aucune vidéo n’est simulée et aucune API payante n’est utilisée.
            </p>
          )}
        </div>
      </div>

      {/* Dismissible error / action feedback */}
      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl bg-rose-950/60 border border-rose-400/35 px-4 py-3 flex items-start justify-between gap-2.5 text-xs sm:text-sm text-rose-100"
        >
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 font-semibold text-white">
              <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
              <span>{errorMsg}</span>
            </div>
            {statusNotice && (
              <p className="text-xs text-rose-100/90 leading-relaxed pl-6">{statusNotice}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setStatusNotice(null);
            }}
            className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-rose-200 hover:bg-rose-500/20 shrink-0"
            aria-label="Fermer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main STUDIO VIDÉO layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left controls: ANIMER MA PHOTO + description + formats + GÉNÉRER LA VIDÉO */}
        <div className="lg:col-span-7 space-y-4">
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-4">
            {/* 1. Button ANIMER MA PHOTO */}
            <div className="space-y-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handlePhotoPick}
                className="hidden"
              />

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex-1 sm:flex-initial min-h-[48px] px-4 rounded-xl bg-[#0E1B36] hover:bg-[#16294F] border border-[#38BDF8]/40 text-white text-xs sm:text-sm font-bold tracking-wide inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                >
                  <ImagePlus className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <span>ANIMER MA PHOTO</span>
                </button>

                {photoUrl && (
                  <button
                    type="button"
                    onClick={handleRemovePhoto}
                    className="min-h-[44px] px-3 rounded-xl bg-[#060D1F] hover:bg-rose-500/15 border border-white/10 text-xs font-medium text-rose-300 inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Retirer</span>
                  </button>
                )}
              </div>

              {photoUrl && (
                <div className="flex items-center gap-3 p-2.5 rounded-xl bg-[#060D1F] border border-[#38BDF8]/20">
                  <img
                    src={photoUrl}
                    alt="Photo importée"
                    className="w-14 h-14 rounded-lg object-cover border border-white/10 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-white truncate">
                      {photoName || 'Photo sélectionnée'}
                    </p>
                    <p className="text-[11px] text-[#7DD3FC]">
                      Prête pour animation photo ou montage local
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Description text field (FR / LN / KG + mic) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="studio-video-prompt"
                  className="text-xs sm:text-sm font-semibold text-white"
                >
                  Décrivez la vidéo souhaitée
                </label>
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
                id="studio-video-prompt"
                rows={4}
                value={promptText}
                onChange={(e) => setPromptText(e.target.value)}
                placeholder={
                  language === 'ln'
                    ? 'Ndakisa : Muntu oyo azali koseka malembe, na nsima ya zando ya Kinshasa...'
                    : language === 'kg'
                      ? 'Mbandu : Muntu ke seka malembe na zandu ya Kinshasa...'
                      : 'Exemple : Une femme africaine souriante marche au lever du soleil sur une avenue animée de Kinshasa, caméra fluide, lumière dorée...'
                }
                className="w-full rounded-xl bg-[#060D1F] border border-white/10 focus:border-[#38BDF8]/65 px-3.5 py-3 text-sm text-white placeholder:text-slate-400 focus:outline-none leading-relaxed"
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
                  <span>
                    {isRecording ? 'Arrêter' : isTranscribing ? 'Transcription...' : 'Dicter'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleTranslate()}
                  disabled={isTranslating || !promptText.trim()}
                  className="min-h-[44px] px-3.5 rounded-xl bg-[#0E1B36] hover:bg-[#16294F] disabled:opacity-45 border border-[#38BDF8]/25 text-xs font-semibold text-white inline-flex items-center gap-2 whitespace-nowrap"
                >
                  {isTranslating ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
                  ) : (
                    <Languages className="w-4 h-4 text-[#38BDF8]" />
                  )}
                  <span>Optimiser en anglais</span>
                </button>
              </div>

              {englishPrompt && (
                <div className="pt-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[#7DD3FC]">
                      Prompt prêt pour moteurs IA vidéo (EN)
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyPrompt()}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[#0E1B36] hover:bg-[#16294F] text-[11px] font-medium text-white inline-flex items-center gap-1"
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
            </div>

            {/* 3. Format selector: 9:16, 16:9, 1:1 */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-200">
                Format de la vidéo
              </span>
              <div className="grid grid-cols-3 gap-2">
                {FORMAT_OPTIONS.map((fmt) => {
                  const Icon = fmt.icon;
                  const active = aspectRatio === fmt.id;
                  return (
                    <button
                      key={fmt.id}
                      type="button"
                      onClick={() => onAspectRatioChange(fmt.id)}
                      className={`min-h-[54px] px-2 py-2 rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-colors ${
                        active
                          ? 'bg-[#16294F] border-[#38BDF8] text-white'
                          : 'bg-[#060D1F] border-white/10 text-slate-300 hover:text-white'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold">
                        <Icon className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                        <span>{fmt.label}</span>
                      </span>
                      <span className="text-[11px] text-slate-400">{fmt.sub}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4. Prominent primary button: GÉNÉRER LA VIDÉO */}
            <button
              type="button"
              onClick={() => void handleGenerateVideo()}
              disabled={isGenerating}
              className="w-full min-h-[54px] px-5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] active:scale-[0.99] disabled:opacity-60 text-white font-display font-bold text-sm sm:text-base tracking-wide inline-flex items-center justify-center gap-2.5 glow-blue transition-all"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin shrink-0" />
                  <span>CONNEXION AU MOTEUR...</span>
                </>
              ) : (
                <>
                  <Film className="w-5 h-5 shrink-0" />
                  <span>GÉNÉRER LA VIDÉO</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right: Video preview space + TÉLÉCHARGER MP4 */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display font-semibold text-sm sm:text-base text-white">
                Prévisualisation vidéo
              </h2>
              <span className="text-xs font-semibold text-[#7DD3FC] tabular-nums">
                {aspectRatio}
              </span>
            </div>

            {/* Dynamic aspect-ratio preview frame */}
            <div
              className={`relative mx-auto rounded-xl overflow-hidden border border-[#38BDF8]/25 bg-[#040914] flex items-center justify-center ${previewFrameClass}`}
            >
              {generatedVideoUrl ? (
                <video
                  src={generatedVideoUrl}
                  controls
                  playsInline
                  className="w-full h-full object-contain bg-black"
                />
              ) : (
                <>
                  {photoUrl && (
                    <img
                      src={photoUrl}
                      alt="Aperçu de votre photo"
                      className="absolute inset-0 w-full h-full object-cover opacity-35"
                    />
                  )}
                  <div className="relative z-10 px-4 py-5 text-center space-y-2 max-w-[260px]">
                    <div className="w-11 h-11 mx-auto rounded-xl bg-[#0E1B36]/90 border border-[#38BDF8]/30 flex items-center justify-center">
                      <Film className="w-5 h-5 text-[#38BDF8]" />
                    </div>
                    <p className="text-xs sm:text-sm font-bold text-white">
                      {serviceStatus.connected
                        ? 'Votre vidéo apparaîtra ici'
                        : 'Service vidéo non connecté'}
                    </p>
                    <p className="text-[11px] text-slate-300 leading-relaxed">
                      {serviceStatus.connected
                        ? `Format sélectionné : ${aspectRatio}`
                        : 'Aucune génération simulée. Utilisez un service gratuit ci-dessous ou le Montage gratuit.'}
                    </p>
                  </div>
                </>
              )}
            </div>

            {/* 6. Button TÉLÉCHARGER MP4 (enabled only after genuine generation) */}
            {generatedVideoUrl ? (
              <a
                href={generatedVideoUrl}
                download={`blanchard-ai-video-${aspectRatio.replace(':', 'x')}.mp4`}
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-bold tracking-wide inline-flex items-center justify-center gap-2 glow-blue transition-colors"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>TÉLÉCHARGER MP4</span>
              </a>
            ) : (
              <button
                type="button"
                disabled
                className="w-full min-h-[48px] px-4 rounded-xl bg-[#0E1B36] border border-white/10 text-slate-400 text-sm font-bold tracking-wide inline-flex items-center justify-center gap-2 opacity-60 cursor-not-allowed"
                title="Disponible uniquement après une génération vidéo réelle réussie"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>TÉLÉCHARGER MP4</span>
              </button>
            )}

            {/* Shortcut to local free Montage editor */}
            <button
              type="button"
              onClick={() =>
                onOpenEditor(
                  photoUrl
                    ? {
                        url: photoUrl,
                        name: photoName || 'Photo importée',
                        titleText: promptText.trim().slice(0, 48),
                        aspectRatio,
                      }
                    : undefined
                )
              }
              className="w-full min-h-[44px] px-4 rounded-xl bg-[#060D1F] hover:bg-[#0E1B36] border border-[#38BDF8]/25 text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
            >
              <Scissors className="w-4 h-4 text-[#38BDF8] shrink-0" />
              <span>
                {photoUrl
                  ? 'Animer cette photo dans le Montage gratuit'
                  : 'Ouvrir le Montage gratuit local'}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Verified free external AI video engines */}
      <FreeServicesBar
        mode={photoUrl ? 'image' : 'text'}
        englishPrompt={englishPrompt || promptText}
      />
    </div>
  );
}
