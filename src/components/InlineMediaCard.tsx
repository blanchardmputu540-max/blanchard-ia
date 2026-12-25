import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  Eye,
  Film,
  Image as ImageIcon,
  Info,
  Loader2,
  Lock,
  Maximize2,
  Moon,
  MoveHorizontal,
  Music,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Upload,
  X,
} from 'lucide-react';
import { buildPosterSvg, svgToDataUrl } from '../../shared/svgDesign';
import {
  computeImageQualityTier,
  formatFileSizeFr,
  getQualityTierLabel,
  inspectImageBytes,
} from '../../shared/imageMeta';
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
    { mimeType: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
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

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Subtle 3x3 sharpening convolution (preserves facial structure & skin naturalness).
 * amount: 0..100 mapped conservatively to 0..0.65 strength to avoid harsh halos.
 */
function applyCanvasSharpen(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  amount: number
): void {
  if (amount <= 0 || w * h > 2_800_000) return;
  const strength = (Math.min(100, Math.max(0, amount)) / 100) * 0.6;
  const imageData = ctx.getImageData(0, 0, w, h);
  const src = imageData.data;
  const out = new Uint8ClampedArray(src.length);
  out.set(src);

  const rowStride = w * 4;
  for (let y = 1; y < h - 1; y += 1) {
    const row = y * rowStride;
    for (let x = 1; x < w - 1; x += 1) {
      const i = row + x * 4;
      for (let c = 0; c < 3; c += 1) {
        const center = src[i + c];
        const neighbors =
          (src[i - 4 + c] + src[i + 4 + c] + src[i - rowStride + c] + src[i + rowStride + c]) *
          0.25;
        const val = center + (center - neighbors) * strength;
        out[i + c] = val < 0 ? 0 : val > 255 ? 255 : val;
      }
      out[i + 3] = src[i + 3];
    }
  }
  imageData.data.set(out);
  ctx.putImageData(imageData, 0, 0);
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
  const [saturation, setSaturation] = useState(initialSettings?.saturation ?? 100);
  const [sharpness, setSharpness] = useState(initialSettings?.sharpness ?? 0);
  const [rotation, setRotation] = useState(initialSettings?.rotation ?? 0);
  const [filter, setFilter] = useState<PhotoFilter>(initialSettings?.filter ?? 'none');
  const [cropRatio, setCropRatio] = useState<CropRatio>(initialSettings?.cropRatio ?? 'original');
  const [caption, setCaption] = useState(initialSettings?.caption ?? '');
  const [showOriginal, setShowOriginal] = useState(false);
  const [srcDims, setSrcDims] = useState<{ w: number; h: number } | null>(null);
  const [outDims, setOutDims] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgRef.current = img;
      setSrcDims({ w: img.naturalWidth || img.width, h: img.naturalHeight || img.height });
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
    const maxDim = 2560;

    if (cropRatio === '9:16') {
      // Never artificially upscale beyond native pixels
      const maxH = Math.min(1920, Math.max(srcH, 720));
      outH = srcH < 720 ? srcH : maxH;
      outW = Math.round((outH * 9) / 16);
      if (outW > srcW && srcW > 0) {
        outW = srcW;
        outH = Math.round((outW * 16) / 9);
      }
    } else if (cropRatio === '16:9') {
      const maxW = Math.min(1920, Math.max(srcW, 720));
      outW = srcW < 720 ? srcW : maxW;
      outH = Math.round((outW * 9) / 16);
      if (outH > srcH && srcH > 0) {
        outH = srcH;
        outW = Math.round((outH * 16) / 9);
      }
    } else if (cropRatio === '1:1') {
      const side = Math.min(1440, Math.max(256, Math.min(srcW, srcH)));
      outW = side;
      outH = side;
    } else if (outW > maxDim || outH > maxDim) {
      const scale = maxDim / Math.max(outW, outH);
      outW = Math.round(outW * scale);
      outH = Math.round(outH * scale);
    }

    canvas.width = outW;
    canvas.height = outH;
    setOutDims({ w: outW, h: outH });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, outW, outH);
    ctx.fillStyle = '#060D1F';
    ctx.fillRect(0, 0, outW, outH);

    if (!showOriginal) {
      const filterCss = [
        `brightness(${brightness}%)`,
        `contrast(${contrast}%)`,
        `saturate(${saturation}%)`,
        filter === 'bw'
          ? 'grayscale(100%)'
          : filter === 'sepia'
            ? 'sepia(82%)'
            : filter === 'warm'
              ? 'saturate(116%) sepia(14%)'
              : '',
      ]
        .filter(Boolean)
        .join(' ');
      ctx.filter = filterCss;
    }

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

    if (!showOriginal && sharpness > 0) {
      applyCanvasSharpen(ctx, outW, outH, sharpness);
    }

    if (!showOriginal && caption.trim()) {
      ctx.save();
      const fontSize = Math.max(24, Math.round(outW * 0.052));
      ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const y = outH - Math.round(outH * 0.07);
      const text = caption.trim().slice(0, 80);
      ctx.fillStyle = 'rgba(0,0,0,0.56)';
      const metrics = ctx.measureText(text);
      const padX = Math.round(fontSize * 0.72);
      const boxH = fontSize + Math.round(fontSize * 0.7);
      ctx.beginPath();
      ctx.roundRect(outW / 2 - metrics.width / 2 - padX, y - boxH + Math.round(fontSize * 0.22), metrics.width + padX * 2, boxH, 14);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(text, outW / 2, y);
      ctx.restore();
    }
  }, [brightness, contrast, saturation, sharpness, rotation, filter, cropRatio, caption, showOriginal, loaded]);

  const applyAutoEnhance = () => {
    setShowOriginal(false);
    setFilter('none');
    setBrightness(102);
    setContrast(108);
    setSaturation(106);
    setSharpness(32);
  };

  const resetAll = () => {
    setShowOriginal(false);
    setFilter('none');
    setBrightness(100);
    setContrast(100);
    setSaturation(100);
    setSharpness(0);
    setRotation(0);
    setCropRatio('original');
    setCaption('');
  };

  const handleDownload = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const url = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    const base = (imageName || 'photo').replace(/\.[^.]+$/, '');
    a.href = url;
    a.download = `${base}-blanch-ia-${canvas.width}x${canvas.height}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const srcTier = srcDims ? computeImageQualityTier(srcDims.w, srcDims.h) : null;

  return (
    <div className="mt-3 space-y-3">
      <div className="relative overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[#060D1F] flex items-center justify-center max-h-[380px]">
        {!loaded ? (
          <div className="py-10 flex items-center gap-2 text-xs text-slate-300">
            <Loader2 className="w-4 h-4 animate-spin text-[#38BDF8]" />
            <span>Chargement de l’éditeur...</span>
          </div>
        ) : (
          <canvas ref={canvasRef} className="max-h-[380px] w-auto h-auto object-contain" />
        )}
        {loaded && (
          <button
            type="button"
            onClick={() => setShowOriginal((v) => !v)}
            className="absolute top-2.5 right-2.5 min-h-[30px] px-2.5 rounded-full bg-black/55 hover:bg-black/75 text-white text-[11px] font-medium inline-flex items-center gap-1 backdrop-blur-sm transition-colors"
          >
            <Eye className="w-3 h-3" />
            <span>{showOriginal ? 'Voir retouchée' : 'Original'}</span>
          </button>
        )}
      </div>

      {srcDims && outDims && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
          <span>
            Source : <strong className="text-[var(--text-secondary)]">{srcDims.w}×{srcDims.h} px</strong>
            {srcTier ? ` (${getQualityTierLabel(srcTier)})` : ''} · Export PNG :{' '}
            <strong className="text-[var(--text-accent)]">{outDims.w}×{outDims.h} px</strong>
          </span>
          {srcTier === 'low' || srcTier === 'standard' ? (
            <span className="text-amber-400">
              Aucun agrandissement artificiel (source non HD)
            </span>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={applyAutoEnhance}
          className="min-h-[34px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 bg-[var(--accent-tint)] text-[var(--text-accent)] border border-[var(--border-accent-strong)] hover:bg-[#2563EB] hover:text-white transition-colors"
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>Amélioration auto (visage préservé)</span>
        </button>
        <button
          type="button"
          onClick={resetAll}
          className="min-h-[34px] px-2.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-subtle)] hover:text-[var(--text-primary)] transition-colors"
        >
          Réinitialiser
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <label className="space-y-1 text-[var(--text-secondary)]">
          <div className="flex justify-between">
            <span>Netteté (contours & yeux)</span>
            <span className="tabular-nums font-medium">{sharpness}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            value={sharpness}
            onChange={(e) => {
              setShowOriginal(false);
              setSharpness(Number(e.target.value));
            }}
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
            onChange={(e) => {
              setShowOriginal(false);
              setContrast(Number(e.target.value));
            }}
            className="w-full accent-[#2563EB]"
          />
        </label>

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
            onChange={(e) => {
              setShowOriginal(false);
              setBrightness(Number(e.target.value));
            }}
            className="w-full accent-[#2563EB]"
          />
        </label>

        <label className="space-y-1 text-[var(--text-secondary)]">
          <div className="flex justify-between">
            <span>Couleurs (saturation)</span>
            <span className="tabular-nums font-medium">{saturation}%</span>
          </div>
          <input
            type="range"
            min={50}
            max={160}
            value={saturation}
            onChange={(e) => {
              setShowOriginal(false);
              setSaturation(Number(e.target.value));
            }}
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
            onClick={() => {
              setShowOriginal(false);
              setFilter(item.id);
            }}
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
          onChange={(e) => {
            setShowOriginal(false);
            setCaption(e.target.value);
          }}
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
          <span>Télécharger PNG original</span>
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

  const handleDownloadPng = async (size: number) => {
    if (!card.svgDataUrl) return;
    setExporting(true);
    try {
      await downloadSvgAsPng(card.svgDataUrl, size, size, `${slug}-${size}px-blanch-ia.png`);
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
          onClick={() => void handleDownloadPng(2048)}
          disabled={exporting}
          className="min-h-[40px] px-4 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{exporting ? 'Export PNG...' : 'PNG HD 2048 px'}</span>
        </button>
        <button
          type="button"
          onClick={() => void handleDownloadPng(1024)}
          disabled={exporting}
          className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>PNG 1024 px</span>
        </button>
        <a
          href={card.svgDataUrl}
          download={`${slug}-blanch-ia.svg`}
          className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>SVG vectoriel</span>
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
        ? { w: 1920, h: 1080 }
        : { w: 1080, h: 1080 };
  const slug =
    (card.posterData?.title || 'affiche').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) ||
    'affiche';

  const handleDownloadPng = async () => {
    setExporting(true);
    try {
      await downloadSvgAsPng(dataUrl, dims.w, dims.h, `${slug}-${dims.w}x${dims.h}.png`);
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
          <span>{exporting ? 'Export PNG...' : `PNG Full HD (${dims.w}×${dims.h})`}</span>
        </button>
        <a
          href={dataUrl}
          download={`${slug}-${ratio.replace(':', 'x')}.svg`}
          className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" />
          <span>SVG vectoriel</span>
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
  const [videoQuality, setVideoQuality] = useState<'1080p' | '720p'>('1080p');
  const [overlayText, setOverlayText] = useState(initialOverlayText || '');
  const [rendering, setRendering] = useState(false);
  const [progress, setProgress] = useState(0);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoExt, setVideoExt] = useState('mp4');
  const [videoMeta, setVideoMeta] = useState<{
    w: number;
    h: number;
    bytes: number;
    fps: number;
    sourceNote?: string;
  } | null>(null);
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
    setVideoMeta(null);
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

      const srcW = img.naturalWidth || img.width;
      const srcH = img.naturalHeight || img.height;
      const isFullHd = videoQuality === '1080p';
      const dims = isFullHd
        ? aspectRatio === '9:16'
          ? { w: 1080, h: 1920 }
          : aspectRatio === '1:1'
            ? { w: 1080, h: 1080 }
            : { w: 1920, h: 1080 }
        : aspectRatio === '9:16'
          ? { w: 720, h: 1280 }
          : aspectRatio === '1:1'
            ? { w: 720, h: 720 }
            : { w: 1280, h: 720 };

      const canvas = document.createElement('canvas');
      canvas.width = dims.w;
      canvas.height = dims.h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Contexte graphique indisponible.');

      const fps = 30;
      const bitrate = isFullHd ? 6_000_000 : 4_000_000;
      const stream = canvas.captureStream(fps);
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, {
          mimeType: supported.mimeType,
          videoBitsPerSecond: bitrate,
        });
      } catch {
        recorder = new MediaRecorder(stream, { mimeType: supported.mimeType });
      }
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
          const linearT = Math.min(1, elapsed / durationMs);
          const t = easeInOutCubic(linearT);
          setProgress(Math.round(linearT * 100));
          ctx.clearRect(0, 0, dims.w, dims.h);
          ctx.fillStyle = '#060D1F';
          ctx.fillRect(0, 0, dims.w, dims.h);

          const zoom =
            motion === 'zoom-out'
              ? 1.16 - t * 0.14
              : motion === 'pan-right'
                ? 1.12
                : 1.0 + t * 0.14;
          const panRange = Math.round(dims.w * 0.065);
          const panX = motion === 'pan-right' ? (t - 0.5) * panRange : (t - 0.5) * Math.round(dims.w * 0.015);

          ctx.save();
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          if (motion === 'fade') {
            ctx.globalAlpha = Math.min(1, linearT * 2.8) * Math.min(1, (1 - linearT) * 3.4 + 0.12);
          }
          drawCoverImage(ctx, img, dims.w, dims.h, zoom, panX);
          ctx.restore();

          if (titleText) {
            ctx.save();
            const fontSize = Math.max(28, Math.round(dims.w * 0.052));
            ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", system-ui, -apple-system, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            const y = dims.h - Math.round(dims.h * 0.08);
            const metrics = ctx.measureText(titleText);
            const padX = Math.round(fontSize * 0.7);
            const boxH = fontSize + Math.round(fontSize * 0.65);
            ctx.fillStyle = 'rgba(6, 13, 31, 0.68)';
            ctx.beginPath();
            ctx.roundRect(
              dims.w / 2 - metrics.width / 2 - padX,
              y - boxH + Math.round(fontSize * 0.2),
              metrics.width + padX * 2,
              boxH,
              Math.round(fontSize * 0.45)
            );
            ctx.fill();
            ctx.fillStyle = '#FFFFFF';
            ctx.fillText(titleText, dims.w / 2, y);
            ctx.restore();
          }

          if (linearT < 1) {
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
      const sourceNote =
        srcW < dims.w || srcH < dims.h
          ? `Note : la photo source (${srcW}×${srcH} px) est inférieure à la résolution cible (${dims.w}×${dims.h} px).`
          : undefined;
      setVideoExt(supported.ext);
      setVideoMeta({
        w: dims.w,
        h: dims.h,
        bytes: blob.size,
        fps,
        sourceNote,
      });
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

        {(['1080p', '720p'] as const).map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => setVideoQuality(q)}
            className={`min-h-[30px] px-2 rounded-lg text-[11px] font-semibold border transition-colors ${
              videoQuality === q
                ? 'bg-[#0EA5E9]/20 text-[#38BDF8] border-[#38BDF8]/60'
                : 'bg-transparent text-[var(--text-muted)] border-[var(--border-subtle)]'
            }`}
          >
            {q === '1080p' ? 'Full HD 1080p' : 'HD 720p'}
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
              <span>Export {videoQuality} ({progress}%)</span>
            </>
          ) : (
            <>
              <Film className="w-3.5 h-3.5" />
              <span>Animer ({aspectRatio} · {videoQuality})</span>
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
            className="w-full max-h-[360px] rounded-xl bg-black border border-[var(--border-subtle)]"
          />
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={videoUrl}
              download={`blanch-ia-${videoMeta?.w || ''}x${videoMeta?.h || ''}.${videoExt}`}
              className="min-h-[38px] px-3.5 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Télécharger ({videoExt.toUpperCase()} original)</span>
            </a>
            {videoMeta && (
              <span className="text-[11px] text-[var(--text-muted)]">
                {videoMeta.w}×{videoMeta.h} px · {videoMeta.fps} ips · {formatFileSizeFr(videoMeta.bytes)}
              </span>
            )}
          </div>
          {videoMeta?.sourceNote && (
            <p className="text-[11px] text-amber-400">{videoMeta.sourceNote}</p>
          )}
        </div>
      )}
    </div>
  );
}

interface BudgetSnapshotClient {
  paidEnginesEnabled: boolean;
  maxBudgetUsd: number;
  spentUsd: number;
  remainingUsd: number;
  openaiKeyConfigured: boolean;
  models: {
    imagePrimary: string;
    imageFast: string;
    chat: string;
    stt: string;
    tts: string;
  };
  estimates: {
    imageLowUsd: number;
    imageMediumUsd: number;
    imageHighUsd: number;
  };
  lockReason: string | null;
}

function OpenAiImageGuardPanel({
  card,
  onUpdateCard,
}: {
  card: InlineMediaCardData;
  onUpdateCard?: (nextCard: InlineMediaCardData) => void;
}) {
  const [open, setOpen] = useState(false);
  const [budget, setBudget] = useState<BudgetSnapshotClient | null>(null);
  const [loadingBudget, setLoadingBudget] = useState(false);
  const [variant, setVariant] = useState<'sunburst' | 'flare'>('sunburst');
  const [quality, setQuality] = useState<'low' | 'medium' | 'high'>('medium');
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadBudget = async () => {
    setLoadingBudget(true);
    try {
      const res = await fetch('/api/budget', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as BudgetSnapshotClient;
        setBudget(data);
      }
    } catch {
      // Keep UI honest with fallback lock notice
    } finally {
      setLoadingBudget(false);
    }
  };

  useEffect(() => {
    if (open && !budget && !loadingBudget) {
      void loadBudget();
    }
  }, [open, budget, loadingBudget]);

  const estUsd =
    quality === 'low'
      ? (budget?.estimates.imageLowUsd ?? 0.025)
      : quality === 'high'
        ? (budget?.estimates.imageHighUsd ?? 0.053)
        : (budget?.estimates.imageMediumUsd ?? 0.044);

  const isLocked = !budget || budget.lockReason !== null || !budget.paidEnginesEnabled || budget.maxBudgetUsd <= 0;
  const promptText = (card.originalPrompt || card.promptEnglish || '').trim();

  const handleConfirmGenerate = async () => {
    if (isLocked || sending || !promptText) return;
    setSending(true);
    setFeedback(null);
    try {
      const size =
        card.aspectRatio === '9:16'
          ? '1024x1536'
          : card.aspectRatio === '16:9'
            ? '1536x1024'
            : '1024x1024';
      const res = await fetch('/api/openai/image/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: promptText,
          variant,
          quality,
          size,
          confirmPaid: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        base64?: string;
        mimeType?: string;
        width?: number;
        height?: number;
        bytes?: number;
        qualityTier?: InlineMediaCardData['qualityTier'];
        qualityLabel?: string;
        model?: string;
        error?: string;
      };
      if (res.ok && data.ok && data.base64 && onUpdateCard) {
        onUpdateCard({
          ...card,
          status: 'ready',
          title: `Image HD (${data.model || 'OpenAI'})`,
          message: '',
          generatedImageUrl: `data:${data.mimeType || 'image/png'};base64,${data.base64}`,
          generatedImageMime: data.mimeType || 'image/png',
          imageWidth: data.width,
          imageHeight: data.height,
          imageBytes: data.bytes,
          qualityTier: data.qualityTier,
          qualityLabel: data.qualityLabel,
          qualityNote: undefined,
          provider: data.model || 'OpenAI GPT Image 2.6',
        });
        void loadBudget();
      } else {
        setFeedback(data.error || `Appel bloqué ou refusé (HTTP ${res.status}).`);
        void loadBudget();
      }
    } catch {
      setFeedback('Connexion impossible au serveur. Aucune dépense enregistrée.');
    } finally {
      setSending(false);
    }
  };

  return (
    <details
      open={open}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="mt-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 max-w-[540px]"
    >
      <summary className="cursor-pointer select-none list-none flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
        <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
        <span>
          Version HD OpenAI ({budget?.paidEnginesEnabled && budget.maxBudgetUsd > 0 ? 'confirmation requise' : 'verrouillée · 0 USD'})
        </span>
      </summary>

      <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--text-muted)]">
          <span>
            Modèles préparés : <strong className="text-[var(--text-secondary)]">Sunburst / Flare</strong>
          </span>
          <span className="tabular-nums">
            Budget :{' '}
            <strong className="text-[var(--text-secondary)]">
              ${(budget?.spentUsd ?? 0).toFixed(2)} / ${(budget?.maxBudgetUsd ?? 0).toFixed(2)}
            </strong>
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'sunburst', label: 'Sunburst (détaillé)' },
              { id: 'flare', label: 'Flare (rapide)' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setVariant(item.id)}
              className={`min-h-[30px] px-2.5 rounded-lg border font-medium transition-colors ${
                variant === item.id
                  ? 'bg-[var(--accent-tint)] text-[var(--text-accent)] border-[var(--border-accent-strong)]'
                  : 'bg-transparent text-[var(--text-muted)] border-[var(--border-subtle)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'low', label: `Basse (~$${(budget?.estimates.imageLowUsd ?? 0.025).toFixed(3)})` },
              { id: 'medium', label: `Moyenne (~$${(budget?.estimates.imageMediumUsd ?? 0.044).toFixed(3)})` },
              { id: 'high', label: `Haute (~$${(budget?.estimates.imageHighUsd ?? 0.053).toFixed(3)})` },
            ] as const
          ).map((q) => (
            <button
              key={q.id}
              type="button"
              onClick={() => setQuality(q.id)}
              className={`min-h-[28px] px-2.5 rounded-lg border font-medium tabular-nums transition-colors ${
                quality === q.id
                  ? 'bg-[#2563EB] text-white border-[#2563EB]'
                  : 'bg-transparent text-[var(--text-muted)] border-[var(--border-subtle)]'
              }`}
            >
              {q.label}
            </button>
          ))}
        </div>

        <p className="leading-relaxed text-[var(--text-muted)]">
          {loadingBudget
            ? 'Vérification du verrou budgétaire serveur...'
            : budget?.lockReason
              ? budget.lockReason
              : `Coût estimé avant envoi : $${estUsd.toFixed(3)} USD. Cliquez ci-dessous uniquement si vous autorisez cet appel.`}
        </p>

        {feedback && <p className="text-rose-400 leading-relaxed">{feedback}</p>}

        <button
          type="button"
          disabled={isLocked || sending || !promptText}
          onClick={() => void handleConfirmGenerate()}
          className="min-h-[34px] px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-[var(--bg-surface-hover)] disabled:text-[var(--text-muted)] disabled:border disabled:border-[var(--border-subtle)] disabled:cursor-not-allowed text-white font-semibold inline-flex items-center gap-1.5 transition-colors"
        >
          {sending ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Génération en cours...</span>
            </>
          ) : (
            <>
              <Lock className="w-3.5 h-3.5" />
              <span>
                {isLocked
                  ? 'Désactivé (budget 0 USD)'
                  : `Confirmer et payer ~$${estUsd.toFixed(3)}`}
              </span>
            </>
          )}
        </button>
      </div>
    </details>
  );
}

function FreeAiVideoPanel({ card }: { card: InlineMediaCardData }) {
  const [busy, setBusy] = useState(false);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<{ w: number; h: number; duration: number; bytes: number; provider: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (videoUrl) URL.revokeObjectURL(videoUrl);
    };
  }, [videoUrl]);

  const handleGenerate = async () => {
    if (busy) return;
    const promptEnglish = (card.promptEnglish || '').trim();
    const promptFallback = (card.originalPrompt || card.message || '').trim();
    if (!promptEnglish && !promptFallback) {
      setError('Décrivez d’abord une scène vidéo dans le chat.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/video/generate-free', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          promptEnglish,
          prompt: promptFallback,
          aspectRatio: card.aspectRatio || '16:9',
        }),
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || !contentType.startsWith('video/')) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(
          data.error ||
            `La génération vidéo IA gratuite n’est pas disponible actuellement (HTTP ${res.status}).`
        );
        return;
      }

      const blob = await res.blob();
      if (blob.size < 10_000) {
        setError('Le fichier vidéo reçu est incomplet.');
        return;
      }
      if (videoUrl) URL.revokeObjectURL(videoUrl);
      const rawProvider = res.headers.get('x-provider') || 'LTX-Video Distilled';
      let provider = rawProvider;
      try {
        provider = decodeURIComponent(rawProvider);
      } catch {
        provider = rawProvider;
      }
      setMeta({
        w: Number(res.headers.get('x-video-width') || '0'),
        h: Number(res.headers.get('x-video-height') || '0'),
        duration: Number(res.headers.get('x-video-duration') || '2'),
        bytes: blob.size,
        provider,
      });
      setVideoUrl(URL.createObjectURL(blob));
    } catch {
      setError('Connexion interrompue avec le moteur gratuit LTX-Video.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => void handleGenerate()}
          disabled={busy}
          className="min-h-[36px] px-3.5 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
        >
          {busy ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Génération MP4 IA (LTX-Video)...</span>
            </>
          ) : (
            <>
              <Film className="w-3.5 h-3.5" />
              <span>Essayer une vraie scène vidéo IA (LTX-Video · gratuit)</span>
            </>
          )}
        </button>
        <span className="text-[11px] text-[var(--text-muted)]">
          Quota partagé ZeroGPU (sans carte bancaire)
        </span>
      </div>

      {error && (
        <p className="text-xs leading-relaxed text-amber-300 flex items-start gap-1.5">
          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </p>
      )}

      {videoUrl && (
        <div className="space-y-2 pt-1">
          <video
            src={videoUrl}
            controls
            playsInline
            className="w-full max-h-[360px] rounded-xl bg-black border border-[var(--border-accent)]"
          />
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={videoUrl}
              download={`blanch-ia-ltx-${meta?.w || ''}x${meta?.h || ''}.mp4`}
              className="min-h-[36px] px-3.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Télécharger MP4 original</span>
            </a>
            {meta && (
              <span className="text-[11px] text-[var(--text-muted)]">
                {meta.provider} · {meta.w}×{meta.h} px · {meta.duration}s · {formatFileSizeFr(meta.bytes)}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

async function downloadNativeImageFormat(
  imageUrl: string,
  format: 'png' | 'jpeg',
  filename: string
): Promise<void> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Impossible de lire le fichier image original.'));
    el.src = imageUrl;
  });
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponible.');
  ctx.imageSmoothingEnabled = false;
  if (format === 'jpeg') {
    ctx.fillStyle = '#040914';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(img, 0, 0, w, h);
  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const quality = format === 'jpeg' ? 0.95 : undefined;
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Export impossible.'))),
      mime,
      quality
    );
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function GeneratedImageView({
  card,
  onUpdateCard,
}: {
  card: InlineMediaCardData;
  onUpdateCard?: (nextCard: InlineMediaCardData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [exportingFmt, setExportingFmt] = useState<'png' | 'jpeg' | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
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
        width?: number;
        height?: number;
        bytes?: number;
        qualityTier?: InlineMediaCardData['qualityTier'];
        qualityLabel?: string;
        qualityNote?: string;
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
          imageWidth: data.width,
          imageHeight: data.height,
          imageBytes: data.bytes,
          qualityTier: data.qualityTier,
          qualityLabel: data.qualityLabel,
          qualityNote: data.qualityNote,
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
      if (blob.size < 4096) {
        onUpdateCard({
          ...card,
          status: 'error',
          title: 'Image incomplète',
          message: 'Le fichier image reçu est vide ou de qualité insuffisante.',
        });
        return;
      }
      const bytesBuf = new Uint8Array(await blob.arrayBuffer());
      const info = inspectImageBytes(bytesBuf, blob.type || 'image/jpeg');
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
        imageWidth: info?.width,
        imageHeight: info?.height,
        imageBytes: blob.size,
        qualityTier: info?.qualityTier,
        qualityLabel: info?.qualityLabel,
        qualityNote:
          info && info.qualityTier === 'standard'
            ? `Résolution réelle plafonnée à ${info.width}×${info.height} px par le moteur gratuit (sana). Aucun agrandissement artificiel appliqué.`
            : undefined,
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
    const dimSlug = card.imageWidth && card.imageHeight ? `${card.imageWidth}x${card.imageHeight}` : 'image';
    const dimText =
      card.imageWidth && card.imageHeight ? `${card.imageWidth}×${card.imageHeight} px` : '';
    const sizeText = formatFileSizeFr(card.imageBytes);

    const handleFormatExport = async (fmt: 'png' | 'jpeg') => {
      if (!card.generatedImageUrl || exportingFmt) return;
      setExportingFmt(fmt);
      try {
        await downloadNativeImageFormat(
          card.generatedImageUrl,
          fmt,
          `blanch-ia-${dimSlug}.${fmt === 'png' ? 'png' : 'jpg'}`
        );
      } finally {
        setExportingFmt(null);
      }
    };

    return (
      <div className="mt-2.5 space-y-2.5">
        <div className="relative overflow-hidden rounded-2xl border border-[var(--border-accent)] bg-[#040914] max-w-[540px] group">
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            className="block w-full text-left focus:outline-none cursor-zoom-in"
            title="Voir l’image en taille native réelle"
          >
            <img
              src={card.generatedImageUrl}
              alt={card.originalPrompt || 'Image générée par BLANCH IA'}
              className="w-full h-auto max-h-[540px] object-contain block"
            />
          </button>
          <button
            type="button"
            onClick={() => setLightboxOpen(true)}
            className="absolute top-2.5 right-2.5 min-h-[30px] px-2.5 rounded-full bg-black/60 hover:bg-black/80 text-white text-[11px] font-medium inline-flex items-center gap-1 backdrop-blur-sm transition-colors"
          >
            <Maximize2 className="w-3 h-3" />
            <span>Taille réelle</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={card.generatedImageUrl}
            download={`blanch-ia-${dimSlug}-original.${ext}`}
            className="min-h-[40px] px-4 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>Télécharger (original)</span>
          </a>

          <button
            type="button"
            disabled={exportingFmt !== null}
            onClick={() => void handleFormatExport('png')}
            className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>{exportingFmt === 'png' ? 'Export PNG...' : 'PNG sans perte'}</span>
          </button>

          <button
            type="button"
            disabled={exportingFmt !== null}
            onClick={() => void handleFormatExport('jpeg')}
            className="min-h-[40px] px-3.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>{exportingFmt === 'jpeg' ? 'Export JPEG...' : 'JPEG 95%'}</span>
          </button>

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
        </div>

        <p className="text-[11px] text-[var(--text-muted)]">
          {[card.provider, dimText, sizeText, card.qualityLabel].filter(Boolean).join(' · ')}
        </p>

        {card.qualityNote && (
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)] flex items-start gap-1.5">
            <Info className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            <span>{card.qualityNote}</span>
          </p>
        )}

        <OpenAiImageGuardPanel card={card} onUpdateCard={onUpdateCard} />

        {lightboxOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Aperçu en taille native réelle"
            onClick={() => setLightboxOpen(false)}
            className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex flex-col items-center justify-center p-4 overflow-auto"
          >
            <button
              type="button"
              onClick={() => setLightboxOpen(false)}
              className="fixed top-4 right-4 min-h-[40px] min-w-[40px] rounded-full bg-white/15 hover:bg-white/25 text-white inline-flex items-center justify-center transition-colors"
              aria-label="Fermer l’aperçu"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={card.generatedImageUrl}
              alt={card.originalPrompt || 'Image originale taille réelle'}
              onClick={(e) => e.stopPropagation()}
              className="max-w-none max-h-none rounded-lg border border-white/15 shadow-2xl"
              style={
                card.imageWidth && card.imageHeight
                  ? { width: `${card.imageWidth}px`, height: `${card.imageHeight}px` }
                  : undefined
              }
            />
            <p
              onClick={(e) => e.stopPropagation()}
              className="mt-3 text-xs text-slate-300 text-center"
            >
              Résolution native originale : {dimText || 'inconnue'}
              {sizeText ? ` · ${sizeText}` : ''}
              {card.qualityLabel ? ` · ${card.qualityLabel}` : ''}
            </p>
          </div>
        )}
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

interface EnhancedMeta {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  bytes: number;
  qualityLabel: string;
  provider: string;
  fidelity: number;
  upscaleUsed: number;
  upscaleNote?: string;
  ext: string;
}

function readBlobAsBase64(blob: Blob): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const match = res.match(/^data:([^;]+);base64,(.*)$/s);
      if (!match) {
        reject(new Error('Lecture de la photo impossible.'));
        return;
      }
      resolve({ mimeType: match[1] || blob.type || 'image/jpeg', base64: match[2] });
    };
    reader.onerror = () => reject(new Error('Erreur de lecture du fichier image.'));
    reader.readAsDataURL(blob);
  });
}

async function prepareImageForEnhance(
  sourceUrl: string
): Promise<{ base64: string; mimeType: string }> {
  const response = await fetch(sourceUrl);
  const blob = await response.blob();
  const mime = (blob.type || 'image/jpeg').split(';')[0].trim().toLowerCase();

  // Keep original untouched up to 5.4 MB for maximum fidelity
  if (
    blob.size <= 5_400_000 &&
    (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp')
  ) {
    return readBlobAsBase64(blob);
  }

  // Gently downscale oversized phone photos (> 5.4 MB) to fit API limits with high quality
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Format d’image non pris en charge.'));
      el.src = objectUrl;
    });
    const maxDim = 2048;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas indisponible.');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Compression de la photo impossible.'))),
        'image/jpeg',
        0.92
      );
    });
    return readBlobAsBase64(outBlob);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function PhotoEnhancerPanel({
  initialImageUrl,
  initialImageName,
  initialFidelity = 0.75,
  initialUpscale = 2,
}: {
  initialImageUrl?: string;
  initialImageName?: string;
  initialFidelity?: number;
  initialUpscale?: 1 | 2;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pickedUrl, setPickedUrl] = useState<string | null>(null);
  const [pickedName, setPickedName] = useState<string | undefined>(undefined);
  const [fidelity, setFidelity] = useState<number>(
    Math.max(0.5, Math.min(0.95, initialFidelity))
  );
  const [upscale, setUpscale] = useState<1 | 2>(initialUpscale === 1 ? 1 : 2);
  const [backgroundEnhance, setBackgroundEnhance] = useState(true);
  const [busy, setBusy] = useState(false);
  const [enhancedUrl, setEnhancedUrl] = useState<string | null>(null);
  const [enhancedMeta, setEnhancedMeta] = useState<EnhancedMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [split, setSplit] = useState(50);

  const activeSourceUrl = pickedUrl || initialImageUrl || null;
  const activeSourceName = pickedName || initialImageName || 'photo';

  useEffect(() => {
    return () => {
      if (pickedUrl) URL.revokeObjectURL(pickedUrl);
    };
  }, [pickedUrl]);

  useEffect(() => {
    return () => {
      if (enhancedUrl) URL.revokeObjectURL(enhancedUrl);
    };
  }, [enhancedUrl]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) {
      setError('Format non pris en charge. Choisissez une image JPG, PNG ou WebP.');
      e.target.value = '';
      return;
    }
    setError(null);
    if (pickedUrl) URL.revokeObjectURL(pickedUrl);
    if (enhancedUrl) {
      URL.revokeObjectURL(enhancedUrl);
      setEnhancedUrl(null);
    }
    setEnhancedMeta(null);
    setPickedUrl(URL.createObjectURL(file));
    setPickedName(file.name);
    e.target.value = '';
  };

  const handleEnhance = async () => {
    if (!activeSourceUrl || busy) return;
    setBusy(true);
    setError(null);

    try {
      const { base64, mimeType } = await prepareImageForEnhance(activeSourceUrl);
      const res = await fetch('/api/photo/enhance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64,
          mimeType,
          fileName: activeSourceName,
          fidelity,
          upscale,
          faceAlign: true,
          backgroundEnhance,
          faceUpsample: true,
        }),
      });

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.ok || !contentType.startsWith('image/')) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        setError(
          errData.error ||
            `Impossible d’améliorer la photo pour le moment (HTTP ${res.status}). Réessayez ou utilisez l’éditeur local ci-dessous.`
        );
        return;
      }

      const blob = await res.blob();
      if (blob.size < 1024) {
        setError('La photo améliorée reçue est invalide. Veuillez réessayer.');
        return;
      }

      if (enhancedUrl) URL.revokeObjectURL(enhancedUrl);
      const nextUrl = URL.createObjectURL(blob);
      const ext = contentType.includes('png')
        ? 'png'
        : contentType.includes('webp')
          ? 'webp'
          : 'jpg';
      const decodeHdr = (name: string, fallback: string) => {
        const raw = res.headers.get(name);
        if (!raw) return fallback;
        try {
          return decodeURIComponent(raw);
        } catch {
          return raw;
        }
      };

      setEnhancedUrl(nextUrl);
      setSplit(50);
      setEnhancedMeta({
        width: Number(res.headers.get('x-image-width') || '0'),
        height: Number(res.headers.get('x-image-height') || '0'),
        sourceWidth: Number(res.headers.get('x-source-width') || '0'),
        sourceHeight: Number(res.headers.get('x-source-height') || '0'),
        bytes: blob.size,
        qualityLabel: decodeHdr('x-quality-label', ''),
        provider: decodeHdr('x-provider', 'CodeFormer (open-source, gratuit)'),
        fidelity: Number(res.headers.get('x-fidelity') || String(fidelity)),
        upscaleUsed: Number(res.headers.get('x-upscale-used') || String(upscale)),
        upscaleNote: res.headers.get('x-upscale-note')
          ? decodeHdr('x-upscale-note', '')
          : undefined,
        ext,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Connexion interrompue avec le moteur gratuit CodeFormer. Réessayez.'
      );
    } finally {
      setBusy(false);
    }
  };

  const baseSlug = activeSourceName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 32) || 'photo';

  return (
    <div className="mt-3 space-y-3">
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 flex items-start gap-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
        <Info className="w-3.5 h-3.5 text-[var(--text-accent)] shrink-0 mt-0.5" />
        <span>
          L’API officielle <strong className="text-[var(--text-secondary)]">Remini</strong> est
          définitivement arrêtée. BLANCH IA utilise le moteur gratuit open-source{' '}
          <strong className="text-[var(--text-secondary)]">CodeFormer</strong> (sans carte bancaire)
          pour restaurer les visages, déflouter et agrandir en HD.
        </span>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={handleFileChange}
      />

      {!activeSourceUrl ? (
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="w-full min-h-[120px] rounded-xl border border-dashed border-[var(--border-accent-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] flex flex-col items-center justify-center gap-2 px-4 py-6 text-center transition-colors"
        >
          <Upload className="w-6 h-6 text-[var(--text-accent)]" />
          <span className="text-xs sm:text-sm font-semibold text-[var(--text-strong)]">
            Importer une photo à améliorer (JPG, PNG, WebP)
          </span>
          <span className="text-[11px] text-[var(--text-muted)]">
            Portraits flous, anciennes photos ou clichés à rendre plus nets
          </span>
        </button>
      ) : (
        <div className="space-y-3">
          {/* Interactive Before / After Comparison Preview */}
          <div className="relative overflow-hidden rounded-xl border border-[var(--border-accent)] bg-[#040914] flex items-center justify-center select-none">
            <img
              src={activeSourceUrl}
              alt="Photo originale avant amélioration"
              className="w-full h-auto max-h-[440px] object-contain block pointer-events-none"
            />

            {enhancedUrl && (
              <>
                <img
                  src={enhancedUrl}
                  alt="Photo améliorée HD par CodeFormer"
                  className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                  style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                />

                {/* Vertical divider line & handle */}
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.85)] z-10"
                  style={{ left: `${split}%`, transform: 'translateX(-50%)' }}
                >
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[#2563EB] border-2 border-white text-white shadow-lg flex items-center justify-center">
                    <MoveHorizontal className="w-4 h-4" />
                  </div>
                </div>

                {/* Corner labels */}
                <span className="pointer-events-none absolute top-2.5 left-2.5 z-10 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
                  Après HD
                </span>
                <span className="pointer-events-none absolute top-2.5 right-2.5 z-10 rounded-full bg-black/65 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-sm">
                  Avant
                </span>

                {/* Accessible touch/mouse range overlay */}
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={split}
                  aria-label="Comparer avant et après l’amélioration"
                  onChange={(e) => setSplit(Number(e.target.value))}
                  className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize z-20 m-0"
                />
              </>
            )}

            {busy && (
              <div className="absolute inset-0 z-30 bg-[#040914]/70 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 px-4 text-center">
                <Loader2 className="w-6 h-6 animate-spin text-[#38BDF8]" />
                <p className="text-xs sm:text-sm font-semibold text-white">
                  Restauration HD en cours (CodeFormer)...
                </p>
                <p className="text-[11px] text-slate-300">
                  Environ 4 à 15 secondes · Préservation du visage active
                </p>
              </div>
            )}
          </div>

          {enhancedUrl && enhancedMeta && (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span>
                  {enhancedMeta.sourceWidth > 0 && (
                    <>
                      Source :{' '}
                      <strong className="text-[var(--text-secondary)]">
                        {enhancedMeta.sourceWidth}×{enhancedMeta.sourceHeight} px
                      </strong>{' '}
                      →{' '}
                    </>
                  )}
                  Résultat :{' '}
                  <strong className="text-[var(--text-accent)]">
                    {enhancedMeta.width}×{enhancedMeta.height} px
                  </strong>
                  {enhancedMeta.qualityLabel ? ` · ${enhancedMeta.qualityLabel}` : ''} ·{' '}
                  {formatFileSizeFr(enhancedMeta.bytes)}
                </span>
                <span className="text-[var(--text-muted)]">
                  Glissez sur l’image pour comparer
                </span>
              </div>
              {enhancedMeta.upscaleNote && (
                <p className="text-[11px] text-amber-400">{enhancedMeta.upscaleNote}</p>
              )}
            </div>
          )}

          {/* Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { label: 'Ancienne / floue', fid: 0.55, up: 2 as const },
                { label: 'Portrait net (recommandé)', fid: 0.75, up: 2 as const },
                { label: 'Identité max', fid: 0.9, up: 1 as const },
              ] as const
            ).map((preset) => {
              const active =
                Math.abs(fidelity - preset.fid) < 0.04 && upscale === preset.up;
              return (
                <button
                  key={preset.label}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setFidelity(preset.fid);
                    setUpscale(preset.up);
                  }}
                  className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium border transition-colors ${
                    active
                      ? 'bg-[var(--accent-tint)] text-[var(--text-accent)] border-[var(--border-accent-strong)]'
                      : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {/* Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <label className="space-y-1 text-[var(--text-secondary)]">
              <div className="flex justify-between">
                <span>Fidélité du visage</span>
                <span className="tabular-nums font-medium">{Math.round(fidelity * 100)}%</span>
              </div>
              <input
                type="range"
                min={50}
                max={95}
                step={5}
                value={Math.round(fidelity * 100)}
                disabled={busy}
                onChange={(e) => setFidelity(Number(e.target.value) / 100)}
                className="w-full accent-[#2563EB]"
              />
              <div className="flex justify-between text-[10px] text-[var(--text-muted)]">
                <span>Plus restauré</span>
                <span>Visage exact</span>
              </div>
            </label>

            <div className="space-y-1.5 text-[var(--text-secondary)]">
              <span>Résolution cible</span>
              <div className="flex items-center gap-1.5">
                {([1, 2] as const).map((factor) => (
                  <button
                    key={factor}
                    type="button"
                    disabled={busy}
                    onClick={() => setUpscale(factor)}
                    className={`flex-1 min-h-[34px] px-2.5 rounded-lg text-xs font-medium border transition-colors ${
                      upscale === factor
                        ? 'bg-[#2563EB] text-white border-[#2563EB]'
                        : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-surface-hover)]'
                    }`}
                  >
                    {factor === 1 ? '1× Restaurer' : '2× HD'}
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] cursor-pointer select-none pt-0.5">
                <input
                  type="checkbox"
                  checked={backgroundEnhance}
                  disabled={busy}
                  onChange={(e) => setBackgroundEnhance(e.target.checked)}
                  className="accent-[#2563EB] rounded"
                />
                <span>Améliorer aussi l’arrière-plan</span>
              </label>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-rose-400/35 bg-rose-500/10 px-3 py-2.5 flex items-start gap-2 text-xs text-rose-200">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p>{error}</p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Astuce : l’éditeur local ci-dessous fonctionne hors-ligne sans limite de quota.
                </p>
              </div>
            </div>
          )}

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleEnhance()}
              disabled={busy}
              className="min-h-[40px] px-4 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              {busy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Amélioration en cours...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{enhancedUrl ? 'Relancer l’amélioration' : 'Améliorer en HD'}</span>
                </>
              )}
            </button>

            {enhancedUrl && enhancedMeta && (
              <a
                href={enhancedUrl}
                download={`${baseSlug}-hd-${enhancedMeta.width}x${enhancedMeta.height}.${enhancedMeta.ext}`}
                className="min-h-[40px] px-4 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-accent)] text-[var(--text-accent)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Télécharger la photo améliorée ({enhancedMeta.ext.toUpperCase()})</span>
              </a>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-3 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-xs font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Changer de photo</span>
            </button>
          </div>

          {!initialImageUrl && activeSourceUrl && (
            <details className="pt-2 border-t border-[var(--border-subtle)]">
              <summary className="cursor-pointer select-none text-xs font-medium text-[var(--text-accent)] hover:underline list-none flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Éditeur local hors-ligne (filtres, recadrage, texte, netteté manuelle)</span>
              </summary>
              <LocalPhotoEditor
                imageUrl={activeSourceUrl}
                imageName={activeSourceName}
              />
            </details>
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
        : card.showPhotoEnhancer
          ? Sparkles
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

      {card.showPhotoEnhancer && (
        <PhotoEnhancerPanel
          initialImageUrl={card.sourceImageUrl}
          initialImageName={card.sourceImageName}
          initialFidelity={card.enhanceFidelity}
          initialUpscale={card.enhanceUpscale}
        />
      )}

      {card.showLocalPhotoEditor && card.sourceImageUrl && (
        card.showPhotoEnhancer ? (
          <details className="mt-3 pt-3 border-t border-[var(--border-subtle)] group">
            <summary className="cursor-pointer select-none text-xs font-medium text-[var(--text-accent)] hover:underline list-none flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Éditeur local hors-ligne (filtres, recadrage, texte, netteté manuelle)</span>
            </summary>
            <LocalPhotoEditor
              imageUrl={card.sourceImageUrl}
              imageName={card.sourceImageName}
              initialSettings={card.editSettings}
            />
          </details>
        ) : (
          <LocalPhotoEditor
            imageUrl={card.sourceImageUrl}
            imageName={card.sourceImageName}
            initialSettings={card.editSettings}
          />
        )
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

      {card.kind === 'video' && <FreeAiVideoPanel card={card} />}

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
