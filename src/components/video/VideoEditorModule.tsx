import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Download,
  Film,
  ImagePlus,
  Loader2,
  Mic,
  Monitor,
  Music,
  Play,
  Plus,
  Smartphone,
  Square,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { createId } from '../../lib/storage';
import { getSupportedRecordingMimeType } from '../../lib/audio';
import type {
  EditorClip,
  EditorSubtitle,
  PhotoMotionPreset,
  VideoAspectRatio,
} from '../../types';

interface VideoEditorModuleProps {
  aspectRatio: VideoAspectRatio;
  onAspectRatioChange: (ratio: VideoAspectRatio) => void;
  incomingPhoto: { url: string; name: string; titleText: string; nonce: number } | null;
}

const MOTION_PRESETS: Array<{ id: PhotoMotionPreset; label: string }> = [
  { id: 'zoom-in', label: 'Zoom avant' },
  { id: 'zoom-out', label: 'Zoom arrière' },
  { id: 'pan-right', label: 'Panoramique' },
  { id: 'static', label: 'Statique' },
];

const TITLE_COLORS = [
  { id: '#FFFFFF', label: 'Blanc' },
  { id: '#7DD3FC', label: 'Bleu lumineux' },
  { id: '#FCD34D', label: 'Or' },
];

function chooseExportMime(): { mimeType: string; ext: 'mp4' | 'webm' } {
  if (typeof MediaRecorder === 'undefined') {
    return { mimeType: '', ext: 'webm' };
  }
  const mp4Candidates = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1', 'video/mp4'];
  for (const m of mp4Candidates) {
    if (MediaRecorder.isTypeSupported(m)) return { mimeType: m, ext: 'mp4' };
  }
  const webmCandidates = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  for (const m of webmCandidates) {
    if (MediaRecorder.isTypeSupported(m)) return { mimeType: m, ext: 'webm' };
  }
  return { mimeType: '', ext: 'webm' };
}

function drawCoverFrame(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  scale = 1,
  panX = 0
) {
  if (!srcW || !srcH) return;
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;
  let drawW = dstW;
  let drawH = dstH;

  if (srcRatio > dstRatio) {
    drawH = dstH * scale;
    drawW = drawH * srcRatio;
  } else {
    drawW = dstW * scale;
    drawH = drawW / srcRatio;
  }

  const dx = (dstW - drawW) / 2 + panX;
  const dy = (dstH - drawH) / 2;
  ctx.drawImage(source, dx, dy, drawW, drawH);
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = test;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

export function VideoEditorModule({
  aspectRatio,
  onAspectRatioChange,
  incomingPhoto,
}: VideoEditorModuleProps) {
  const [clips, setClips] = useState<EditorClip[]>([]);
  const [subtitles, setSubtitles] = useState<EditorSubtitle[]>([]);
  const [qualityPreset, setQualityPreset] = useState<'eco' | 'hd'>('eco'); // eco = 540p lightweight for Tecno Pop 10

  const [titleText, setTitleText] = useState('');
  const [titlePosition, setTitlePosition] = useState<'top' | 'center' | 'bottom'>('top');
  const [titleColor, setTitleColor] = useState('#FFFFFF');

  const [subText, setSubText] = useState('');
  const [subStart, setSubStart] = useState('0');
  const [subEnd, setSubEnd] = useState('4');

  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioName, setAudioName] = useState<string>('');
  const [audioVolume, setAudioVolume] = useState(0.85);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);

  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportedUrl, setExportedUrl] = useState<string | null>(null);
  const [exportedExt, setExportedExt] = useState<'mp4' | 'webm'>('mp4');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const clipInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const cancelRunRef = useRef(false);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);

  const totalDuration = clips.reduce((acc, c) => acc + c.durationSec, 0);

  const canvasW =
    aspectRatio === '9:16'
      ? qualityPreset === 'hd'
        ? 720
        : 540
      : aspectRatio === '1:1'
        ? qualityPreset === 'hd'
          ? 720
          : 540
        : qualityPreset === 'hd'
          ? 1280
          : 960;
  const canvasH =
    aspectRatio === '9:16'
      ? qualityPreset === 'hd'
        ? 1280
        : 960
      : aspectRatio === '1:1'
        ? qualityPreset === 'hd'
          ? 720
          : 540
        : qualityPreset === 'hd'
          ? 720
          : 540;

  // Accept photo passed from Module 1 (Photo vers vidéo)
  useEffect(() => {
    if (!incomingPhoto) return;
    setClips((prev) => [
      ...prev,
      {
        id: createId('clip'),
        type: 'image',
        name: incomingPhoto.name || 'Photo importée',
        url: incomingPhoto.url,
        durationSec: 5,
        motionPreset: 'zoom-in',
      },
    ]);
    if (incomingPhoto.titleText && !titleText) {
      setTitleText(incomingPhoto.titleText);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incomingPhoto?.nonce]);

  // Draw idle preview frame whenever clips/overlays change
  useEffect(() => {
    if (isPreviewing || isExporting) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#040914';
    ctx.fillRect(0, 0, canvasW, canvasH);

    const drawOverlaysOnly = () => {
      drawOverlayText(ctx, canvasW, canvasH, 0);
    };

    const first = clips[0];
    if (!first) {
      ctx.fillStyle = 'rgba(125, 211, 252, 0.7)';
      ctx.font = `600 ${Math.round(canvasW * 0.045)}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Ajoutez un clip ou une photo', canvasW / 2, canvasH / 2);
      return;
    }

    if (first.type === 'image') {
      const img = new Image();
      img.onload = () => {
        ctx.fillStyle = '#040914';
        ctx.fillRect(0, 0, canvasW, canvasH);
        drawCoverFrame(ctx, img, img.naturalWidth, img.naturalHeight, canvasW, canvasH, 1.02, 0);
        drawOverlaysOnly();
      };
      img.src = first.url;
    } else {
      const vid = document.createElement('video');
      vid.src = first.url;
      vid.muted = true;
      vid.playsInline = true;
      vid.currentTime = 0.05;
      vid.onloadeddata = () => {
        ctx.fillStyle = '#040914';
        ctx.fillRect(0, 0, canvasW, canvasH);
        drawCoverFrame(ctx, vid, vid.videoWidth, vid.videoHeight, canvasW, canvasH, 1, 0);
        drawOverlaysOnly();
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clips, titleText, titlePosition, titleColor, subtitles, canvasW, canvasH, isPreviewing, isExporting]);

  useEffect(() => {
    return () => {
      cancelRunRef.current = true;
      voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
      if (exportedUrl) URL.revokeObjectURL(exportedUrl);
    };
  }, [exportedUrl]);

  const drawOverlayText = (
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    currentTimeSec: number
  ) => {
    // Persistent title overlay
    if (titleText.trim()) {
      const fontSize = Math.round(w * 0.056);
      ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = wrapTextLines(ctx, titleText.trim(), w * 0.84);
      const lineH = fontSize * 1.28;
      const boxH = lines.length * lineH + fontSize * 0.6;
      const centerY =
        titlePosition === 'top' ? h * 0.14 : titlePosition === 'bottom' ? h * 0.82 : h * 0.5;

      ctx.fillStyle = 'rgba(4, 9, 20, 0.58)';
      ctx.fillRect(w * 0.06, centerY - boxH / 2, w * 0.88, boxH);

      ctx.fillStyle = titleColor;
      lines.forEach((line, idx) => {
        const y = centerY - ((lines.length - 1) * lineH) / 2 + idx * lineH;
        ctx.fillText(line, w / 2, y);
      });
    }

    // Active timed subtitle
    const activeSub = subtitles.find(
      (s) => currentTimeSec >= s.startSec && currentTimeSec <= s.endSec
    );
    if (activeSub && activeSub.text.trim()) {
      const fontSize = Math.round(w * 0.044);
      ctx.font = `600 ${fontSize}px "DM Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const lines = wrapTextLines(ctx, activeSub.text.trim(), w * 0.86);
      const lineH = fontSize * 1.28;
      const boxH = lines.length * lineH + fontSize * 0.55;
      const centerY = h * 0.88;

      ctx.fillStyle = 'rgba(6, 13, 31, 0.78)';
      ctx.fillRect(w * 0.05, centerY - boxH / 2, w * 0.9, boxH);

      ctx.fillStyle = '#FFFFFF';
      lines.forEach((line, idx) => {
        const y = centerY - ((lines.length - 1) * lineH) / 2 + idx * lineH;
        ctx.fillText(line, w / 2, y);
      });
    }
  };

  const handleAddClips = async (e: ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;

    const added: EditorClip[] = [];
    for (const file of files) {
      if (file.type.startsWith('image/')) {
        const url = URL.createObjectURL(file);
        added.push({
          id: createId('clip'),
          type: 'image',
          name: file.name,
          url,
          durationSec: 4,
          motionPreset: 'zoom-in',
        });
      } else if (file.type.startsWith('video/')) {
        const url = URL.createObjectURL(file);
        const dur = await new Promise<number>((resolve) => {
          const v = document.createElement('video');
          v.preload = 'metadata';
          v.src = url;
          v.onloadedmetadata = () => {
            const d = Number.isFinite(v.duration) && v.duration > 0 ? Math.min(v.duration, 60) : 6;
            resolve(Math.round(d * 10) / 10);
          };
          v.onerror = () => resolve(6);
        });
        added.push({
          id: createId('clip'),
          type: 'video',
          name: file.name,
          url,
          durationSec: dur,
          motionPreset: 'static',
          muted: false,
        });
      }
    }

    if (added.length === 0) {
      setErrorMsg('Sélectionnez des fichiers vidéo (MP4/WebM) ou photo (JPG/PNG/WebP).');
    } else {
      setClips((prev) => [...prev, ...added]);
    }
    e.target.value = '';
  };

  const handlePickAudio = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('audio/')) {
      setErrorMsg('Sélectionnez un fichier audio valide (MP3, WAV, M4A).');
      e.target.value = '';
      return;
    }
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(URL.createObjectURL(file));
    setAudioName(file.name);
    e.target.value = '';
  };

  const toggleVoiceoverRecording = async () => {
    if (isRecordingVoice) {
      voiceRecorderRef.current?.stop();
      return;
    }
    setErrorMsg(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg('Microphone indisponible pour enregistrer la voix off.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceStreamRef.current = stream;
      voiceChunksRef.current = [];
      const mime = getSupportedRecordingMimeType();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      voiceRecorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) voiceChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        voiceStreamRef.current?.getTracks().forEach((t) => t.stop());
        voiceStreamRef.current = null;
        setIsRecordingVoice(false);
        const blob = new Blob(voiceChunksRef.current, { type: rec.mimeType || mime || 'audio/webm' });
        voiceChunksRef.current = [];
        if (blob.size < 400) return;
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        setAudioUrl(URL.createObjectURL(blob));
        setAudioName('Voix off enregistrée');
      };
      rec.start();
      setIsRecordingVoice(true);
    } catch {
      setErrorMsg('Autorisez le microphone pour enregistrer votre voix off.');
    }
  };

  const handleAddSubtitle = () => {
    const start = Math.max(0, Number(subStart) || 0);
    const end = Math.max(start + 0.5, Number(subEnd) || start + 3);
    if (!subText.trim()) return;
    setSubtitles((prev) =>
      [...prev, { id: createId('sub'), startSec: start, endSec: end, text: subText.trim() }].sort(
        (a, b) => a.startSec - b.startSec
      )
    );
    setSubText('');
    setSubStart(String(Math.round(end)));
    setSubEnd(String(Math.round(end + 3)));
  };

  const moveClip = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= clips.length) return;
    setClips((prev) => {
      const next = [...prev];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const removeClip = (id: string) => {
    setClips((prev) => {
      const found = prev.find((c) => c.id === id);
      if (found && found.url.startsWith('blob:')) URL.revokeObjectURL(found.url);
      return prev.filter((c) => c.id !== id);
    });
  };

  const stopPlayback = () => {
    cancelRunRef.current = true;
    activeVideoRef.current?.pause();
    activeAudioRef.current?.pause();
    setIsPreviewing(false);
    setIsExporting(false);
  };

  const runTimeline = async (recordExport: boolean) => {
    if (clips.length === 0) {
      setErrorMsg('Ajoutez d’abord au moins une vidéo ou une photo dans la timeline.');
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    setErrorMsg(null);
    cancelRunRef.current = false;
    setElapsedSec(0);
    setExportProgress(0);

    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let mediaRecorder: MediaRecorder | null = null;
    let recordedChunks: Blob[] = [];
    let audioCtx: AudioContext | null = null;
    let exportMeta: { mimeType: string; ext: 'mp4' | 'webm' } = { mimeType: '', ext: 'webm' };

    // Optional background audio / voiceover track
    let bgAudio: HTMLAudioElement | null = null;
    if (audioUrl) {
      bgAudio = new Audio(audioUrl);
      bgAudio.volume = audioVolume;
      bgAudio.crossOrigin = 'anonymous';
      activeAudioRef.current = bgAudio;
    }

    if (recordExport) {
      if (typeof MediaRecorder === 'undefined' || !canvas.captureStream) {
        setErrorMsg('Votre navigateur ne prend pas en charge l’export vidéo local.');
        return;
      }
      exportMeta = chooseExportMime();
      setExportedExt(exportMeta.ext);

      const canvasStream = canvas.captureStream(24);
      const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];

      if (bgAudio) {
        try {
          audioCtx = new AudioContext();
          const source = audioCtx.createMediaElementSource(bgAudio);
          const dest = audioCtx.createMediaStreamDestination();
          source.connect(dest);
          source.connect(audioCtx.destination);
          dest.stream.getAudioTracks().forEach((t) => tracks.push(t));
        } catch {
          // Proceed video-only if audio graph is blocked
        }
      }

      const combinedStream = new MediaStream(tracks);
      mediaRecorder = exportMeta.mimeType
        ? new MediaRecorder(combinedStream, {
            mimeType: exportMeta.mimeType,
            videoBitsPerSecond: qualityPreset === 'hd' ? 2_200_000 : 1_200_000,
          })
        : new MediaRecorder(combinedStream);

      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
      };

      setIsExporting(true);
      mediaRecorder.start(250);
    } else {
      setIsPreviewing(true);
    }

    if (bgAudio) {
      void bgAudio.play().catch(() => {
        // Autoplay restriction handled gracefully
      });
    }

    const loadedImages = new Map<string, HTMLImageElement>();
    for (const c of clips) {
      if (c.type === 'image') {
        const img = new Image();
        img.src = c.url;
        await new Promise<void>((resolve) => {
          img.onload = () => resolve();
          img.onerror = () => resolve();
        });
        loadedImages.set(c.id, img);
      }
    }

    let globalElapsed = 0;
    try {
      for (const clip of clips) {
        if (cancelRunRef.current) break;

        if (clip.type === 'image') {
          const img = loadedImages.get(clip.id);
          const clipStart = performance.now();
          await new Promise<void>((resolve) => {
            const step = () => {
              if (cancelRunRef.current) {
                resolve();
                return;
              }
              const localSec = (performance.now() - clipStart) / 1000;
              const progress = Math.min(1, localSec / Math.max(0.5, clip.durationSec));
              const totalT = globalElapsed + localSec;

              ctx.fillStyle = '#040914';
              ctx.fillRect(0, 0, canvasW, canvasH);

              if (img && img.naturalWidth > 0) {
                let scale = 1;
                let panX = 0;
                if (clip.motionPreset === 'zoom-in') scale = 1 + progress * 0.14;
                else if (clip.motionPreset === 'zoom-out') scale = 1.14 - progress * 0.14;
                else if (clip.motionPreset === 'pan-right') {
                  scale = 1.14;
                  panX = (progress - 0.5) * canvasW * 0.08;
                }
                drawCoverFrame(ctx, img, img.naturalWidth, img.naturalHeight, canvasW, canvasH, scale, panX);
              }

              drawOverlayText(ctx, canvasW, canvasH, totalT);
              setElapsedSec(Math.min(totalDuration, totalT));
              if (recordExport && totalDuration > 0) {
                setExportProgress(Math.min(99, Math.round((totalT / totalDuration) * 100)));
              }

              if (localSec >= clip.durationSec) {
                resolve();
              } else {
                requestAnimationFrame(step);
              }
            };
            requestAnimationFrame(step);
          });
          globalElapsed += clip.durationSec;
        } else {
          // Real video clip playback onto canvas
          const videoEl = document.createElement('video');
          videoEl.src = clip.url;
          videoEl.muted = Boolean(clip.muted) || recordExport;
          videoEl.playsInline = true;
          activeVideoRef.current = videoEl;

          await new Promise<void>((resolve) => {
            videoEl.onloadeddata = () => resolve();
            videoEl.onerror = () => resolve();
          });

          const clipDur = clip.durationSec || 5;
          const clipStart = performance.now();
          await videoEl.play().catch(() => {});

          await new Promise<void>((resolve) => {
            const step = () => {
              if (cancelRunRef.current || videoEl.ended) {
                resolve();
                return;
              }
              const localSec = (performance.now() - clipStart) / 1000;
              const totalT = globalElapsed + localSec;

              ctx.fillStyle = '#040914';
              ctx.fillRect(0, 0, canvasW, canvasH);
              if (videoEl.videoWidth > 0) {
                drawCoverFrame(
                  ctx,
                  videoEl,
                  videoEl.videoWidth,
                  videoEl.videoHeight,
                  canvasW,
                  canvasH,
                  1,
                  0
                );
              }

              drawOverlayText(ctx, canvasW, canvasH, totalT);
              setElapsedSec(Math.min(totalDuration, totalT));
              if (recordExport && totalDuration > 0) {
                setExportProgress(Math.min(99, Math.round((totalT / totalDuration) * 100)));
              }

              if (localSec >= clipDur) {
                resolve();
              } else {
                requestAnimationFrame(step);
              }
            };
            requestAnimationFrame(step);
          });

          videoEl.pause();
          activeVideoRef.current = null;
          globalElapsed += clipDur;
        }
      }
    } finally {
      if (bgAudio) {
        bgAudio.pause();
        activeAudioRef.current = null;
      }
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          mediaRecorder!.onstop = () => resolve();
          mediaRecorder!.stop();
        });
      }
      if (audioCtx) {
        void audioCtx.close().catch(() => {});
      }

      if (recordExport && !cancelRunRef.current && recordedChunks.length > 0) {
        const finalBlob = new Blob(recordedChunks, {
          type: exportMeta.mimeType || `video/${exportMeta.ext}`,
        });
        if (exportedUrl) URL.revokeObjectURL(exportedUrl);
        setExportedUrl(URL.createObjectURL(finalBlob));
        setExportProgress(100);
      }

      setIsPreviewing(false);
      setIsExporting(false);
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
        {/* Left: Timeline, overlays, audio */}
        <div className="lg:col-span-7 space-y-4">
          {/* Clips timeline */}
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display font-semibold text-sm sm:text-base text-white">
                  Clips & photos ({clips.length})
                </h2>
                <p className="text-[11px] text-slate-400 tabular-nums">
                  Durée totale : {Math.round(totalDuration * 10) / 10}s · Montage local gratuit
                </p>
              </div>

              <input
                ref={clipInputRef}
                type="file"
                accept="video/*,image/*"
                multiple
                onChange={(e) => void handleAddClips(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => clipInputRef.current?.click()}
                className="min-h-[42px] px-3.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Ajouter clips / photos</span>
              </button>
            </div>

            {clips.length === 0 ? (
              <button
                type="button"
                onClick={() => clipInputRef.current?.click()}
                className="w-full min-h-[112px] rounded-xl border border-dashed border-[#38BDF8]/30 bg-[#060D1F] hover:bg-[#0D1A33] flex flex-col items-center justify-center gap-2 px-4 text-center transition-colors"
              >
                <div className="flex items-center gap-2 text-[#38BDF8]">
                  <Film className="w-5 h-5" />
                  <ImagePlus className="w-5 h-5" />
                </div>
                <span className="text-xs sm:text-sm text-white font-medium">
                  Importez des vidéos MP4 ou des photos du téléphone
                </span>
              </button>
            ) : (
              <ul className="space-y-2 max-h-[260px] overflow-y-auto scrollbar-midnight pr-1">
                {clips.map((clip, idx) => (
                  <li
                    key={clip.id}
                    className="p-3 rounded-xl bg-[#060D1F] border border-white/8 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">
                        {idx + 1}. {clip.name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => moveClip(idx, -1)}
                          disabled={idx === 0}
                          className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/8 disabled:opacity-30"
                          aria-label="Monter"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveClip(idx, 1)}
                          disabled={idx === clips.length - 1}
                          className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-white/8 disabled:opacity-30"
                          aria-label="Descendre"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeClip(clip.id)}
                          className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/15"
                          aria-label="Supprimer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <label className="flex items-center gap-1.5 text-slate-300">
                        <span>Durée (s)</span>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={clip.durationSec}
                          onChange={(e) => {
                            const val = Math.max(1, Math.min(60, Number(e.target.value) || 4));
                            setClips((prev) =>
                              prev.map((c) => (c.id === clip.id ? { ...c, durationSec: val } : c))
                            );
                          }}
                          className="w-16 min-h-[32px] px-2 rounded-lg bg-[#0A1429] border border-white/10 text-white tabular-nums"
                        />
                      </label>

                      {clip.type === 'image' && (
                        <select
                          value={clip.motionPreset}
                          onChange={(e) => {
                            const preset = e.target.value as PhotoMotionPreset;
                            setClips((prev) =>
                              prev.map((c) => (c.id === clip.id ? { ...c, motionPreset: preset } : c))
                            );
                          }}
                          className="min-h-[32px] px-2 rounded-lg bg-[#0A1429] border border-white/10 text-white"
                        >
                          {MOTION_PRESETS.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Title & subtitles */}
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-4">
            <div className="space-y-2.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Type className="w-4 h-4 text-[#38BDF8]" />
                <span>Titre / texte principal</span>
              </div>
              <input
                type="text"
                value={titleText}
                onChange={(e) => setTitleText(e.target.value)}
                placeholder="Ex : La vie à Kinshasa · BLANCHARD AI"
                className="w-full min-h-[42px] px-3 rounded-xl bg-[#060D1F] border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#38BDF8]"
              />
              <div className="flex flex-wrap gap-2">
                <select
                  value={titlePosition}
                  onChange={(e) => setTitlePosition(e.target.value as 'top' | 'center' | 'bottom')}
                  className="min-h-[38px] px-2.5 rounded-lg bg-[#060D1F] border border-white/10 text-xs text-white"
                >
                  <option value="top">Position : Haut</option>
                  <option value="center">Position : Centre</option>
                  <option value="bottom">Position : Bas</option>
                </select>
                <div className="flex items-center gap-1.5">
                  {TITLE_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setTitleColor(c.id)}
                      className={`min-h-[38px] px-2.5 rounded-lg border text-xs ${
                        titleColor === c.id
                          ? 'bg-[#16294F] border-[#38BDF8] text-white'
                          : 'bg-[#060D1F] border-white/10 text-slate-300'
                      }`}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Subtitles */}
            <div className="pt-3 border-t border-white/6 space-y-2.5">
              <span className="block text-xs font-semibold text-white">
                Sous-titres horodatés
              </span>
              <div className="flex flex-wrap gap-2">
                <input
                  type="number"
                  min={0}
                  value={subStart}
                  onChange={(e) => setSubStart(e.target.value)}
                  className="w-16 min-h-[40px] px-2 rounded-lg bg-[#060D1F] border border-white/10 text-xs text-white tabular-nums"
                  placeholder="Début"
                  aria-label="Début en secondes"
                />
                <input
                  type="number"
                  min={1}
                  value={subEnd}
                  onChange={(e) => setSubEnd(e.target.value)}
                  className="w-16 min-h-[40px] px-2 rounded-lg bg-[#060D1F] border border-white/10 text-xs text-white tabular-nums"
                  placeholder="Fin"
                  aria-label="Fin en secondes"
                />
                <input
                  type="text"
                  value={subText}
                  onChange={(e) => setSubText(e.target.value)}
                  placeholder="Texte du sous-titre..."
                  className="flex-1 min-w-[140px] min-h-[40px] px-3 rounded-lg bg-[#060D1F] border border-white/10 text-xs text-white placeholder:text-slate-500"
                />
                <button
                  type="button"
                  onClick={handleAddSubtitle}
                  className="min-h-[40px] px-3 rounded-lg bg-[#0E1B36] hover:bg-[#16294F] border border-[#38BDF8]/25 text-xs font-semibold text-white"
                >
                  Ajouter
                </button>
              </div>

              {subtitles.length > 0 && (
                <ul className="space-y-1.5">
                  {subtitles.map((sub) => (
                    <li
                      key={sub.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#060D1F] border border-white/6 text-xs"
                    >
                      <span className="text-[#7DD3FC] tabular-nums shrink-0">
                        {sub.startSec}s–{sub.endSec}s
                      </span>
                      <span className="text-slate-200 truncate flex-1">{sub.text}</span>
                      <button
                        type="button"
                        onClick={() => setSubtitles((prev) => prev.filter((x) => x.id !== sub.id))}
                        className="text-slate-400 hover:text-rose-300"
                        aria-label="Supprimer le sous-titre"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Audio / Music / Voiceover */}
            <div className="pt-3 border-t border-white/6 space-y-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Music className="w-4 h-4 text-[#38BDF8]" />
                <span>Musique ou voix off</span>
              </div>

              <input
                ref={audioInputRef}
                type="file"
                accept="audio/*"
                onChange={handlePickAudio}
                className="hidden"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="min-h-[42px] px-3 rounded-xl bg-[#0E1B36] hover:bg-[#16294F] border border-white/10 text-xs font-medium text-white inline-flex items-center gap-1.5"
                >
                  <Music className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Importer audio</span>
                </button>

                <button
                  type="button"
                  onClick={() => void toggleVoiceoverRecording()}
                  className={`min-h-[42px] px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 ${
                    isRecordingVoice
                      ? 'bg-rose-600/25 border-rose-400 text-rose-100 animate-mic-ring'
                      : 'bg-[#0E1B36] hover:bg-[#16294F] border-white/10 text-white'
                  }`}
                >
                  {isRecordingVoice ? (
                    <>
                      <Square className="w-3.5 h-3.5 fill-current" />
                      <span>Arrêter voix off</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5 text-[#38BDF8]" />
                      <span>Enregistrer voix off</span>
                    </>
                  )}
                </button>

                {audioName && (
                  <button
                    type="button"
                    onClick={() => {
                      if (audioUrl) URL.revokeObjectURL(audioUrl);
                      setAudioUrl(null);
                      setAudioName('');
                    }}
                    className="min-h-[36px] px-2 rounded-lg text-xs text-rose-300 hover:bg-rose-500/15"
                  >
                    Retirer ({audioName.slice(0, 16)})
                  </button>
                )}
              </div>

              {audioUrl && (
                <label className="flex items-center gap-3 text-xs text-slate-300">
                  <span>Volume</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={audioVolume}
                    onChange={(e) => setAudioVolume(Number(e.target.value))}
                    className="flex-1 accent-[#2563EB]"
                  />
                  <span className="tabular-nums w-9 text-right">
                    {Math.round(audioVolume * 100)}%
                  </span>
                </label>
              )}
            </div>
          </div>
        </div>

        {/* Right: Preview Canvas & Real Export */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-2xl bg-[#0A1429] border border-[#38BDF8]/20 p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="font-display font-semibold text-sm text-white">
                Aperçu & export réel
              </span>
              <span className="text-[11px] text-[#7DD3FC] tabular-nums">
                {elapsedSec.toFixed(1)}s / {totalDuration.toFixed(1)}s
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onAspectRatioChange('9:16')}
                className={`flex-1 min-h-[38px] px-2 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1 ${
                  aspectRatio === '9:16'
                    ? 'bg-[#16294F] border-[#38BDF8] text-white'
                    : 'bg-[#060D1F] border-white/10 text-slate-300'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>9:16</span>
              </button>
              <button
                type="button"
                onClick={() => onAspectRatioChange('16:9')}
                className={`flex-1 min-h-[38px] px-2 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1 ${
                  aspectRatio === '16:9'
                    ? 'bg-[#16294F] border-[#38BDF8] text-white'
                    : 'bg-[#060D1F] border-white/10 text-slate-300'
                }`}
              >
                <Monitor className="w-3.5 h-3.5" />
                <span>16:9</span>
              </button>
              <button
                type="button"
                onClick={() => onAspectRatioChange('1:1')}
                className={`flex-1 min-h-[38px] px-2 rounded-lg border text-xs font-medium inline-flex items-center justify-center gap-1 ${
                  aspectRatio === '1:1'
                    ? 'bg-[#16294F] border-[#38BDF8] text-white'
                    : 'bg-[#060D1F] border-white/10 text-slate-300'
                }`}
              >
                <Square className="w-3 h-3" />
                <span>1:1</span>
              </button>
              <select
                value={qualityPreset}
                onChange={(e) => setQualityPreset(e.target.value as 'eco' | 'hd')}
                className="min-h-[38px] px-2 rounded-lg bg-[#060D1F] border border-white/10 text-xs text-white"
                aria-label="Qualité d’export"
              >
                <option value="eco">540p (Léger)</option>
                <option value="hd">720p HD</option>
              </select>
            </div>

            <div
              className={`relative mx-auto rounded-xl overflow-hidden border border-white/10 bg-[#040914] ${
                aspectRatio === '9:16'
                  ? 'max-w-[260px] aspect-[9/16]'
                  : aspectRatio === '1:1'
                    ? 'max-w-[300px] aspect-square'
                    : 'w-full aspect-video'
              }`}
            >
              <canvas ref={canvasRef} className="w-full h-full object-contain block" />
            </div>

            {isExporting && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-[#7DD3FC]">
                  <span>Export en cours...</span>
                  <span className="tabular-nums">{exportProgress}%</span>
                </div>
                <div className="h-2 rounded-full bg-[#060D1F] overflow-hidden">
                  <div
                    className="h-full bg-[#2563EB] transition-all duration-150"
                    style={{ width: `${exportProgress}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2">
              {isPreviewing || isExporting ? (
                <button
                  type="button"
                  onClick={stopPlayback}
                  className="flex-1 min-h-[46px] px-4 rounded-xl bg-white text-[#060D1F] text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <Square className="w-4 h-4 fill-current" />
                  <span>Arrêter</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void runTimeline(false)}
                    disabled={clips.length === 0}
                    className="min-h-[46px] px-4 rounded-xl bg-[#0E1B36] hover:bg-[#16294F] disabled:opacity-45 border border-white/10 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap"
                  >
                    <Play className="w-4 h-4 text-[#38BDF8]" />
                    <span>Aperçu</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void runTimeline(true)}
                    disabled={clips.length === 0}
                    className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 glow-blue whitespace-nowrap"
                  >
                    <Loader2 className={`w-4 h-4 ${isExporting ? 'animate-spin' : 'hidden'}`} />
                    <Film className={`w-4 h-4 ${isExporting ? 'hidden' : ''}`} />
                    <span>Exporter la vidéo</span>
                  </button>
                </>
              )}
            </div>

            {exportedUrl && (
              <div className="pt-3 border-t border-white/8 space-y-3">
                <p className="text-xs font-medium text-[#7DD3FC]">
                  Vidéo exportée avec succès ({exportedExt.toUpperCase()})
                </p>
                <video
                  src={exportedUrl}
                  controls
                  playsInline
                  className="w-full max-h-[260px] rounded-xl bg-black border border-white/10"
                />
                <a
                  href={exportedUrl}
                  download={`blanchard-ai-montage.${exportedExt}`}
                  className="w-full min-h-[44px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  <span>Télécharger {exportedExt.toUpperCase()}</span>
                </a>
              </div>
            )}

            <p className="text-[11px] text-slate-400 leading-relaxed">
              Le rendu est réalisé gratuitement directement sur votre appareil (format MP4 si pris en charge par votre navigateur Android, sinon WebM lisible partout).
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
