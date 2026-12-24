import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Info,
  Loader2,
  Moon,
  Music,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { buildPosterSvg, svgToDataUrl } from '../../shared/svgDesign';
import { FREE_VIDEO_SERVICES } from '../data/freeVideoServices';
import type { InlineMediaCard as InlineMediaCardData, VideoAspectRatio } from '../types';

interface InlineMediaCardProps {
  card: InlineMediaCardData;
  onUpdateCard?: (nextCard: InlineMediaCardData) => void;
}

type PhotoFilter = 'none' | 'bw' | 'sepia' | 'warm';
type CropRatio = 'original' | VideoAspectRatio;

function getSupportedVideoMime(): { mimeType: string; ext: string } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const options = [
    { mimeType: 'video/mp4;codecs=avc1', ext: 'mp4' },
    { mimeType: 'video/mp4', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9', ext: 'webm' },
    { mimeType: 'video/webm;codecs=vp8', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
  ];
  for (const opt of options) {
    try {
      if (MediaRecorder.isTypeSupported(opt.mimeType)) return opt;
    } catch {
      // Ignore unsupported probe
    }
  }
  return null;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  canvasW: number,
  canvasH: number,
  zoom = 1,
  panX = 0
) {
  const imgRatio = img.width / img.height;
  const canvasRatio = canvasW / canvasH;
  let drawW = canvasW;
  let drawH = canvasH;
  if (imgRatio > canvasRatio) {
    drawH = canvasH * zoom;
    drawW = drawH * imgRatio;
  } else {
    drawW = canvasW * zoom;
    drawH = drawW / imgRatio;
  }
  const offsetX = (canvasW - drawW) / 2 + panX;
  const offsetY = (canvasH - drawH) / 2;
  ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
}

function LocalPhotoEditor({
  imageUrl,
  imageName,
  initialSettings,
}: {
  imageUrl: string;
  imageName?: string;
  initialSettings?: InlineMediaCardData['editSettings'];
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [brightness, setBrightness] = useState(initialSettings?.brightness ?? 100);
  const [contrast, setContrast] = useState(initialSettings?.contrast ?? 105);
  const [rotation, setRotation] = useState(initialSettings?.rotation ?? 0);
  const [filter, setFilter] = useState<PhotoFilter>(initialSettings?.filter ?? 'none');
  const [cropRatio, setCropRatio] = useState<CropRatio>(initialSettings?.cropRatio ?? 'original');
  const [caption, setCaption] = useState(initialSettings?.caption ?? '');

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgRef.current = img;
      setLoaded(true);
    };
    img.src = imageUrl;
    return () => {
      imgRef.current = null;
    };
  }, [imageUrl]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !loaded) return;

    const isSwapped = rotation % 180 !== 0;
    const srcW = isSwapped ? img.height : img.width;
    const srcH = isSwapped ? img.width : img.height;

    let outW = srcW;
    let outH = srcH;
    const maxDim = 1080;

    if (cropRatio === '9:16') {
      outW = 720;
      outH = 1280;
    } else if (cropRatio === '16:9') {
      outW = 1280;
      outH = 720;
    } else if (cropRatio === '1:1') {
      outW = 900;
      outH = 900;
    } else if (outW > maxDim || outH > maxDim) {
      const scale = maxDim / Math.max(outW, outH);
      outW = Math.round(outW * scale);
      outH = Math.round(outH * scale);
    }

    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.clearRect(0, 0, outW, outH);
    ctx.fillStyle = '#060D1F';
    ctx.fillRect(0, 0, outW, outH);

    const filterCss = [
      `brightness(${brightness}%)`,
      `contrast(${contrast}%)`,
      filter === 'bw'
        ? 'grayscale(100%)'
        : filter === 'sepia'
          ? 'sepia(82%)'
          : filter === 'warm'
            ? 'saturate(122%) sepia(18%)'
            : '',
    ]
      .filter(Boolean)
      .join(' ');
    ctx.filter = filterCss;

    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((rotation * Math.PI) / 180);

    const targetW = isSwapped ? outH : outW;
    const targetH = isSwapped ? outW : outH;
    const imgRatio = img.width / img.height;
    const boxRatio = targetW / targetH;
    let drawW = targetW;
    let drawH = targetH;
    if (cropRatio === 'original') {
      drawW = targetW;
      drawH = targetH;
    } else if (imgRatio > boxRatio) {
      drawH = targetH;
      drawW = drawH * imgRatio;
    } else {
      drawW = targetW;
      drawH = drawW / imgRatio;
    }

    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    if (caption.trim()) {
      ctx.save();
      const fontSize = Math.max(22, Math.round(outW * 0.055));
      ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const y = outH - Math.round(outH * 0.07);
      const text = caption.trim().slice(0, 80);
      ctx.fillStyle = 'rgba(0,0,0,0.52)';
      const metrics = ctx.measureText(text);
      const padX = 18;
      const boxH = fontSize + 18;
      ctx.beginPath();
      ctx.roundRect(outW / 2 - metrics.width / 2 - padX, y - boxH + 6, metrics.width + padX * 2, boxH, 12);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(text, outW / 2, y);
      ctx.restore();
    }
  }, [brightness, contrast, rotation, filter, cropRatio, caption, loaded]);

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    const base = (imageName || 'photo').replace(/\.[^.]+$/, '');
    a.href = url;
    a.download = `${base}-blanch-ia.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className="mt-3 space-y-3">
      <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#060D1F] flex items-center justify-center max-h-[340px]">
        {!loaded ? (
          <div className="py-10 flex items-center gap-2 text-xs text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
            <span>Chargement de l’éditeur...</span>
          </div>
        ) : (
          <canvas ref={canvasRef} className="max-h-[340px] w-auto h-auto object-contain" />
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="space-y-1 text-[var(--text-secondary)]">
          <div className="flex justify-between">
            <span>Luminosité</span>
            <span className="tabular-nums font-medium">{brightness}%</span>
          </div>
          <input
            type="range"
            min={50}
            max={160}
            value={brightness}
            onChange={(e) => setBrightness(Number(e.target.value))}
            className="w-full accent-[#2563EB]"
          />
        </label>

        <label className="space-y-1 text-[var(--text-secondary)]">
          <div className="flex justify-between">
            <span>Contraste</span>
            <span className="tabular-nums font-medium">{contrast}%</span>
          </div>
          <input
            type="range"
            min={60}
            max={170}
            value={contrast}
            onChange={(e) => setContrast(Number(e.target.value))}
            className="w-full accent-[#2563EB]"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            { id: 'none', label: 'Original' },
            { id: 'bw', label: 'Noir & Blanc' },
            { id: 'sepia', label: 'Sépia' },
            { id: 'warm', label: 'Chaud' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setFilter(item.id)}
            className={`min-h-[34px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
              filter === item.id
                ? 'bg-[#2563EB] text-white border-[#2563EB]'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            {item.label}
          </button>
        ))}

        <button
          type="button"
          onClick={() => setRotation((r) => (r + 90) % 360)}
          className="min-h-[34px] px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)] transition-colors"
        >
          <RotateCw className="w-3.5 h-3.5" />
          <span>Pivoter</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(['original', '9:16', '16:9', '1:1'] as const).map((ratio) => (
          <button
            key={ratio}
            type="button"
            onClick={() => setCropRatio(ratio)}
            className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-medium border transition-colors ${
              cropRatio === ratio
                ? 'bg-[var(--accent-tint)] text-[var(--text-accent)] border-[var(--border-accent-strong)]'
                : 'bg-transparent text-[var(--text-muted)] border-[var(--border-subtle)] hover:bg-[var(--hover-ghost)]'
            }`}
          >
            {ratio === 'original' ? 'Format original' : ratio}
          </button>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <input
          type="text"
          value={caption}
          onChange={(e) => setCaption(e.target.value)}
          placeholder="Ajouter un texte sur la photo (facultatif)..."
          className="flex-1 min-h-[40px] px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-accent-strong)]"
        />
        <button
          type="button"
          onClick={handleDownload}
          disabled={!loaded}
          className="min-h-[40px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Télécharger PNG</span>
        </button>
      </div>
    </div>
  );
}

function downloadSvgAsPng(svgDataUrl: string, width: number, height: number, filename: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas indisponible.'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const pngUrl = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = pngUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      resolve();
    };
    img.onerror = () => reject(new Error('Export PNG impossible.'));
    img.src = svgDataUrl;
  });
}

function LogoPreviewCard({ card }: { card: InlineMediaCardData }) {
  const [darkBg, setDarkBg] = useState(true);
  const [exporting, setExporting] = useState(false);

  if (card.status === 'generating') {
    return (
      <div className="mt-2.5 flex items-center gap-3 rounded-2xl border border-[var(--border-accent)] bg-[var(--bg-surface)] px-4 py-4">
        <Loader2 className="w-5 h-5 text-[var(--text-accent)] animate-spin shrink-0" />
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-medium text-[var(--text-strong)]">
            {card.title || 'Création du logo vectoriel...'}
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            {card.message || 'Patientez quelques secondes...'}
          </p>
        </div>
      </div>
    );
  }

  if (card.status !== 'ready' || !card.svgDataUrl) {
    return (
      <div className="mt-2.5 rounded-2xl border border-rose-400/35 bg-[var(--bg-surface-elevated)] p-3.5 flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
        <div className="min-w-0 space-y-1">
          <p className="text-xs sm:text-[13px] font-semibold text-[var(--text-strong)]">
            {card.title || 'Erreur lors de la création du logo'}
          </p>
          <p className="text-xs text-[var(--text-secondary)]">{card.message}</p>
        </div>
      </div>
    );
  }

  const slug = (card.brandName || 'logo').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'logo';

  const handleDownloadPng = async () => {
    if (!card.svgDataUrl) return;
    setExporting(true);
    try {
      await downloadSvgAsPng(card.svgDataUrl, 1024, 1024, `${slug}-blanch-ia.png`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mt-2.5 space-y-2.5 max-w-[440px]">
      <div
        className={`relative rounded-2xl border border-[var(--border-accent)] p-6 flex items-center justify-center transition-colors ${
          darkBg ? 'bg-[#060D1F]' : 'bg-white'
        }`}
      >
        <img
          src={card.svgDataUrl}
          alt={card.brandName || 'Logo créé par BLANCH IA'}
          className="w-full max-w-[280px] h-auto object-contain block"
        />
        <button
          type="button"
          onClick={() => setDarkBg((v) => !v)}
          className="absolute top-2.5 right-2.5 min-h-[32px] px-2.5 rounded-full bg-black/35 hover:bg-black/50 text-white text-[11px] font-medium inline-flex items-center gap-1 backdrop-blur-sm transition-colors"
          title="Tester sur fond clair ou sombre"
        >
          {darkBg ? <Sun className="w-3 h-3" /> : <Moon className="w-3 h-3" />}
          <span>{darkBg ? 'Fond clair' : 'Fond sombre'}</span>
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleDownloadPng()}
          disabled={exporting}
          className="min-h-[40px] px-4 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{exporting ? 'Export PNG...' : 'Télécharger PNG'}</span>
        </button>
        <a
          href={card.svgDataUrl}
          download={`${slug}-blanch-ia.svg`}
          className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Télécharger SVG</span>
        </a>
      </div>
    </div>
  );
}

function PosterPreviewCard({ card }: { card: InlineMediaCardData }) {
  const [ratio, setRatio] = useState<VideoAspectRatio>(card.aspectRatio || '9:16');
  const [exporting, setExporting] = useState(false);

  const svgMarkup = card.posterData
    ? buildPosterSvg(card.posterData, ratio)
    : card.svgMarkup || '';
  const dataUrl = svgMarkup ? svgToDataUrl(svgMarkup) : card.svgDataUrl || '';

  if (!dataUrl) return null;

  const dims =
    ratio === '9:16'
      ? { w: 1080, h: 1920 }
      : ratio === '16:9'
        ? { w: 1280, h: 720 }
        : { w: 1080, h: 1080 };
  const slug =
    (card.posterData?.title || 'affiche').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) ||
    'affiche';

  const handleDownloadPng = async () => {
    setExporting(true);
    try {
      await downloadSvgAsPng(dataUrl, dims.w, dims.h, `${slug}-${ratio.replace(':', 'x')}.png`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="mt-2.5 space-y-2.5 max-w-[460px]">
      <div className="flex flex-wrap items-center gap-1.5">
        {(['9:16', '1:1', '16:9'] as const).map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRatio(r)}
            className={`min-h-[32px] px-3 rounded-full text-xs font-medium border transition-colors ${
              ratio === r
                ? 'bg-[#2563EB] text-white border-[#2563EB]'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)]'
            }`}
          >
            {r === '9:16' ? '9:16 Story' : r === '1:1' ? '1:1 Carré' : '16:9 Bannière'}
          </button>
        ))}
      </div>

      <div className="overflow-hidden rounded-2xl border border-[var(--border-accent)] bg-[#040914] flex items-center justify-center">
        <img
          src={dataUrl}
          alt={card.posterData?.title || 'Affiche BLANCH IA'}
          className="w-full h-auto max-h-[540px] object-contain block"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleDownloadPng()}
          disabled={exporting}
          className="min-h-[40px] px-4 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{exporting ? 'Export PNG...' : 'Télécharger PNG'}</span>
        </button>
        <a
          href={dataUrl}
          download={`${slug}-${ratio.replace(':', 'x')}.svg`}
          className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Télécharger SVG</span>
        </a>
      </div>
    </div>
  );
}

type LocalMotion = 'zoom-in' | 'zoom-out' | 'pan-right' | 'fade';

function LocalVideoAnimator({
  imageUrl,
  aspectRatio,
  initialMotion,
  initialDuration,
  initialOverlayText,
}: {
  imageUrl: string;
  aspectRatio: VideoAspectRatio;
  initialMotion?: LocalMotion;
  initialDuration?: number;
  initialOverlayText?: string;
}) {
  const [motion, setMotion] = useState<LocalMotion>(initialMotion || 'zoom-in');
  const [durationSec, setDurationSec] = useState<number>(
    initialDuration === 6 || initialDuration === 8 ? initialDuration : 4
  );
  const [overlayText, setOverlayText] = useState(initialOverlayText || '');
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState(0);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoExt, setVideoExt] = useState('webm');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  const handleAnimate = async () => {
    const supported = getSupportedVideoMime();
    if (!supported || typeof HTMLCanvasElement.prototype.captureStream !== 'function') {
      setError('Votre navigateur ne prend pas en charge l’export vidéo local.');
      return;
    }

    setError(null);
    setRendering(true);
    setProgress(0);
    if (videoUrl) {
      URL.revokeObjectURL(videoUrl);
      setVideoUrl(null);
    }

    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Impossible de charger la photo.'));
        el.src = imageUrl;
      });

      const canvas = document.createElement('canvas');
      const dims =
        aspectRatio === '9:16'
          ? { w: 540, h: 960 }
          : aspectRatio === '1:1'
            ? { w: 720, h: 720 }
            : { w: 960, h: 540 };
      canvas.width = dims.w;
      canvas.height = dims.h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Contexte graphique indisponible.');

      const stream = canvas.captureStream(24);
      const recorder = new MediaRecorder(stream, {
        mimeType: supported.mimeType,
        videoBitsPerSecond: 2_400_000,
      });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      const done = new Promise<Blob>((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: supported.mimeType.split(';')[0] }));
        recorder.onerror = () => reject(new Error('Échec de l’encodage vidéo local.'));
      });

      const durationMs = durationSec * 1000;
      const start = performance.now();
      const titleText = overlayText.trim().slice(0, 72);
      recorder.start();

      await new Promise<void>((resolve) => {
        const tick = (now: number) => {
          const elapsed = now - start;
          const t = Math.min(1, elapsed / durationMs);
          setProgress(Math.round(t * 100));
          ctx.clearRect(0, 0, dims.w, dims.h);
          ctx.fillStyle = '#060D1F';
          ctx.fillRect(0, 0, dims.w, dims.h);

          const zoom =
            motion === 'zoom-out'
              ? 1.18 - t * 0.16
              : motion === 'pan-right'
                ? 1.12
                : 1 + t * 0.16;
          const panX = motion === 'pan-right' ? (t - 0.5) * 64 : (t - 0.5) * 16;

          ctx.save();
          if (motion === 'fade') {
            ctx.globalAlpha = Math.min(1, t * 2.6) * Math.min(1, (1 - t) * 3.2 + 0.15);
          }
          drawCoverImage(ctx, img, dims.w, dims.h, zoom, panX);
          ctx.restore();

          if (titleText) {
            ctx.save();
            const fontSize = Math.max(24, Math.round(dims.w * 0.055));
            ctx.font = `700 ${fontSize}px system-ui, -apple-system, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            const y = dims.h - Math.round(dims.h * 0.08);
            const metrics = ctx.measureText(titleText);
            const padX = 18;
            const boxH = fontSize + 18;
            ctx.fillStyle = 'rgba(6, 13, 31, 0.65)';
            ctx.beginPath();
            ctx.roundRect(dims.w / 2 - metrics.width / 2 - padX, y - boxH + 6, metrics.width + padX * 2, boxH, 12);
            ctx.fill();
            ctx.fillStyle = '#FFFFFF';
            ctx.fillText(titleText, dims.w / 2, y);
            ctx.restore();
          }

          if (t < 1) {
            requestAnimationFrame(tick);
          } else {
            resolve();
          }
        };
        requestAnimationFrame(tick);
      });

      recorder.stop();
      const blob = await done;
      stream.getTracks().forEach((tr) => tr.stop());
      setVideoExt(supported.ext);
      setVideoUrl(URL.createObjectURL(blob));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de l’animation locale.');
    } finally {
      setRendering(false);
    }
  };

  return (
    <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            { id: 'zoom-in', label: 'Zoom avant' },
            { id: 'zoom-out', label: 'Zoom arrière' },
            { id: 'pan-right', label: 'Panoramique' },
            { id: 'fade', label: 'Fondu cinéma' },
          ] as const
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => setMotion(m.id)}
            className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium border transition-colors ${
              motion === m.id
                ? 'bg-[#2563EB] text-white border-[#2563EB]'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
            }`}
          >
            {m.label}
          </button>
        ))}

        {([4, 6, 8] as const).map((sec) => (
          <button
            key={sec}
            type="button"
            onClick={() => setDurationSec(sec)}
            className={`min-h-[30px] px-2 rounded-lg text-[11px] font-medium border transition-colors ${
              durationSec === sec
                ? 'bg-[var(--accent-tint)] text-[var(--text-accent)] border-[var(--border-accent-strong)]'
                : 'bg-transparent text-[var(--text-muted)] border-[var(--border-subtle)]'
            }`}
          >
            {sec}s
          </button>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <input
          type="text"
          value={overlayText}
          onChange={(e) => setOverlayText(e.target.value)}
          placeholder="Titre affiché sur la vidéo (facultatif)..."
          className="flex-1 min-h-[38px] px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-accent-strong)]"
        />
        <button
          type="button"
          onClick={() => void handleAnimate()}
          disabled={rendering}
          className="min-h-[38px] px-3.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
        >
          {rendering ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Création {progress}%</span>
            </>
          ) : (
            <>
              <Film className="w-3.5 h-3.5" />
              <span>Animer ({aspectRatio})</span>
            </>
          )}
        </button>
      </div>

      {error && <p className="text-xs text-rose-400">{error}</p>}

      {videoUrl && (
        <div className="space-y-2">
          <video
            src={videoUrl}
            controls
            playsInline
            className="w-full max-h-[340px] rounded-xl bg-black border border-[var(--border-subtle)]"
          />
          <a
            href={videoUrl}
            download={`blanch-ia-animation.${videoExt}`}
            className="min-h-[38px] px-3.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Télécharger ({videoExt.toUpperCase()})</span>
          </a>
        </div>
      )}
    </div>
  );
}

function GeneratedImageView({
  card,
  onUpdateCard,
}: {
  card: InlineMediaCardData;
  onUpdateCard?: (nextCard: InlineMediaCardData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState<number>(card.retryAfterSec ?? 0);

  useEffect(() => {
    setCooldown(card.status === 'error' ? (card.retryAfterSec ?? 0) : 0);
  }, [card.status, card.retryAfterSec]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => {
      setCooldown((s) => (s > 1 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  const handleServerRetry = async () => {
    if (busy || !onUpdateCard) return;
    setBusy(true);
    onUpdateCard({
      ...card,
      status: 'generating',
      title: 'Génération de l’image en cours...',
      message: 'BLANCH IA crée votre image réelle...',
      errorCode: undefined,
      retryAfterSec: undefined,
    });
    try {
      const res = await fetch('/api/image/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: card.originalPrompt || '',
          promptEnglish: card.promptEnglish || '',
          aspectRatio: card.aspectRatio || '1:1',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        imageUrl?: string;
        mimeType?: string;
        promptEnglish?: string;
        provider?: string;
        error?: string;
        errorCode?: string;
        retryAfterSec?: number;
        directUrl?: string;
      };
      if (res.ok && data.ok && data.imageUrl) {
        onUpdateCard({
          ...card,
          status: 'ready',
          title: 'Image générée',
          message: '',
          generatedImageUrl: data.imageUrl,
          generatedImageMime: data.mimeType || 'image/jpeg',
          promptEnglish: data.promptEnglish || card.promptEnglish,
          provider: data.provider || 'Pollinations',
          directUrl: data.directUrl || card.directUrl,
          errorCode: undefined,
          retryAfterSec: undefined,
        });
      } else {
        onUpdateCard({
          ...card,
          status: 'error',
          title: 'Échec de la génération d’image',
          message: data.error || `Erreur du moteur d’image (HTTP ${res.status}).`,
          errorCode: data.errorCode,
          retryAfterSec: data.retryAfterSec,
          promptEnglish: data.promptEnglish || card.promptEnglish,
          directUrl: data.directUrl || card.directUrl,
        });
      }
    } catch (err) {
      onUpdateCard({
        ...card,
        status: 'error',
        title: 'Échec de la génération d’image',
        message:
          err instanceof Error
            ? err.message
            : 'Connexion interrompue avec le moteur d’image.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDirectDeviceRetry = async () => {
    if (busy || !onUpdateCard || !card.directUrl) return;
    setBusy(true);
    onUpdateCard({
      ...card,
      status: 'generating',
      title: 'Génération depuis votre appareil...',
      message: 'Connexion directe au moteur d’image Pollinations...',
      errorCode: undefined,
      retryAfterSec: undefined,
    });
    try {
      const res = await fetch(card.directUrl, { method: 'GET' });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (res.status === 402 || res.status === 429) {
        const retryHdr = Number(res.headers.get('retry-after') || '0');
        onUpdateCard({
          ...card,
          status: 'error',
          title: 'Limite gratuite atteinte',
          message: retryHdr
            ? `Limite gratuite Pollinations atteinte sur ce réseau. Patientez ${Math.ceil(retryHdr)} s puis réessayez.`
            : 'Limite gratuite Pollinations atteinte sur ce réseau (1 image / 45 s). Patientez un instant puis réessayez.',
          errorCode: 'FREE_LIMIT',
          retryAfterSec: retryHdr > 0 ? Math.ceil(retryHdr) : 45,
        });
        return;
      }
      if (!res.ok || !contentType.startsWith('image/')) {
        onUpdateCard({
          ...card,
          status: 'error',
          title: 'Échec de la génération d’image',
          message: `Le moteur d’image n’a pas renvoyé d’image valide (HTTP ${res.status}).`,
        });
        return;
      }
      const blob = await res.blob();
      if (blob.size < 2048) {
        onUpdateCard({
          ...card,
          status: 'error',
          title: 'Image incomplète',
          message: 'Le fichier image reçu est vide ou incomplet.',
        });
        return;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () =>
          typeof reader.result === 'string'
            ? resolve(reader.result)
            : reject(new Error('Lecture du fichier image impossible.'));
        reader.onerror = () => reject(new Error('Erreur de lecture de l’image.'));
        reader.readAsDataURL(blob);
      });
      onUpdateCard({
        ...card,
        status: 'ready',
        title: 'Image générée',
        message: '',
        generatedImageUrl: dataUrl,
        generatedImageMime: blob.type || 'image/jpeg',
        provider: 'Pollinations (sana)',
        errorCode: undefined,
        retryAfterSec: undefined,
      });
    } catch {
      onUpdateCard({
        ...card,
        status: 'error',
        title: 'Connexion directe impossible',
        message: 'Le réseau bloque la requête directe. Utilisez le bouton Réessayer.',
      });
    } finally {
      setBusy(false);
    }
  };

  if (card.status === 'generating') {
    return (
      <div className="mt-2.5 flex items-center gap-3 rounded-2xl border border-[var(--border-accent)] bg-[var(--bg-surface)] px-4 py-4">
        <Loader2 className="w-5 h-5 text-[var(--text-accent)] animate-spin shrink-0" />
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-medium text-[var(--text-strong)]">
            {card.title || 'Génération de l’image en cours...'}
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            {card.message || 'Patientez quelques secondes...'}
          </p>
        </div>
      </div>
    );
  }

  if (card.status === 'ready' && card.generatedImageUrl) {
    const ext = card.generatedImageMime?.includes('png')
      ? 'png'
      : card.generatedImageMime?.includes('webp')
        ? 'webp'
        : 'jpg';
    return (
      <div className="mt-2.5 space-y-2.5">
        <div className="overflow-hidden rounded-2xl border border-[var(--border-accent)] bg-[#040914] max-w-[520px]">
          <img
            src={card.generatedImageUrl}
            alt={card.originalPrompt || 'Image générée par BLANCH IA'}
            className="w-full h-auto max-h-[520px] object-contain block"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={card.generatedImageUrl}
            download={`blanch-ia-image.${ext}`}
            className="min-h-[40px] px-4 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>Télécharger</span>
          </a>

          {onUpdateCard && (
            <button
              type="button"
              onClick={() => void handleServerRetry()}
              disabled={busy}
              className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[var(--text-accent)] shrink-0" />
              <span>Regénérer</span>
            </button>
          )}

          {card.provider && (
            <span className="text-[11px] text-[var(--text-muted)] ml-1">
              {card.provider} · {card.aspectRatio || '1:1'}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Honest real error state with retry & direct-device option
  return (
    <div className="mt-2.5 rounded-2xl border border-rose-400/35 bg-[var(--bg-surface-elevated)] p-3.5 space-y-3">
      <div className="flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
        <div className="min-w-0 space-y-1">
          <p className="text-xs sm:text-[13px] font-semibold text-[var(--text-strong)]">
            {card.title || 'Échec de la génération d’image'}
          </p>
          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            {card.message}
          </p>
        </div>
      </div>

      {onUpdateCard && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleServerRetry()}
            disabled={busy || cooldown > 0}
            className="min-h-[38px] px-3.5 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5 shrink-0" />
            <span>{cooldown > 0 ? `Réessayer (${cooldown}s)` : 'Réessayer'}</span>
          </button>

          {card.directUrl && (
            <button
              type="button"
              onClick={() => void handleDirectDeviceRetry()}
              disabled={busy}
              className="min-h-[38px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50"
            >
              <ImageIcon className="w-3.5 h-3.5 shrink-0" />
              <span>Essayer depuis mon appareil</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function InlineMediaCard({ card, onUpdateCard }: InlineMediaCardProps) {
  if (card.kind === 'image') {
    return <GeneratedImageView card={card} onUpdateCard={onUpdateCard} />;
  }
  if (card.kind === 'logo') {
    return <LogoPreviewCard card={card} />;
  }
  if (card.kind === 'poster') {
    return <PosterPreviewCard card={card} />;
  }

  const Icon =
    card.kind === 'video'
      ? Film
      : card.kind === 'music'
        ? Music
        : card.kind === 'image_edit'
          ? SlidersHorizontal
          : ImageIcon;

  return (
    <div className="mt-3 rounded-xl border border-[var(--border-accent)] bg-[var(--bg-surface-elevated)] p-3.5 sm:p-4 text-[var(--text-primary)]">
      <div className="flex items-start gap-2.5">
        <div className="w-8 h-8 rounded-lg bg-[var(--accent-tint)] text-[var(--text-accent)] flex items-center justify-center shrink-0">
          <Icon className="w-4 h-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs sm:text-[13px] font-semibold text-[var(--text-strong)]">
              {card.title}
            </p>
            {card.aspectRatio && (
              <span className="text-[11px] font-mono text-[var(--text-accent)]">
                {card.aspectRatio}
              </span>
            )}
          </div>
          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            {card.message}
          </p>
        </div>
      </div>

      {card.showLocalPhotoEditor && card.sourceImageUrl && (
        <LocalPhotoEditor
          imageUrl={card.sourceImageUrl}
          imageName={card.sourceImageName}
          initialSettings={card.editSettings}
        />
      )}

      {card.showLocalVideoAnimator && card.sourceImageUrl && (
        <LocalVideoAnimator
          imageUrl={card.sourceImageUrl}
          aspectRatio={card.aspectRatio ?? '9:16'}
          initialMotion={
            card.videoMotionPreset === 'zoom-out' ||
            card.videoMotionPreset === 'pan-right' ||
            card.videoMotionPreset === 'fade'
              ? card.videoMotionPreset
              : 'zoom-in'
          }
          initialDuration={card.videoDurationSec}
          initialOverlayText={card.videoOverlayText}
        />
      )}

      {card.showFreeVideoLinks && (
        <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
            <Info className="w-3.5 h-3.5 shrink-0" />
            <span>Moteurs vidéo externes gratuits (copiez le prompt ci-dessus) :</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {FREE_VIDEO_SERVICES.slice(0, 4).map((svc) => (
              <a
                key={svc.id}
                href={svc.url}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[36px] px-3 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
              >
                <span>{svc.name}</span>
                <ExternalLink className="w-3 h-3 text-[var(--text-accent)] shrink-0" />
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
