export type PosterThemeStyle = 'royal' | 'modern' | 'vibrant' | 'elegant' | 'tech';
export type SvgAspectRatio = '9:16' | '16:9' | '1:1';

export interface PosterDesignData {
  badge?: string;
  title: string;
  subtitle?: string;
  dateTime?: string;
  location?: string;
  highlights?: string[];
  cta?: string;
  contact?: string;
  themeStyle: PosterThemeStyle;
  primaryColor: string;
  accentColor: string;
  bgColor: string;
  textColor?: string;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

export function normalizePosterData(raw: Record<string, unknown>, fallbackTitle: string): PosterDesignData {
  const styleRaw = raw.theme_style ?? raw.themeStyle;
  const themeStyle: PosterThemeStyle =
    styleRaw === 'royal' ||
    styleRaw === 'modern' ||
    styleRaw === 'vibrant' ||
    styleRaw === 'elegant' ||
    styleRaw === 'tech'
      ? styleRaw
      : 'royal';

  const defaults: Record<PosterThemeStyle, { primary: string; accent: string; bg: string; text: string }> = {
    royal: { primary: '#1D4ED8', accent: '#F59E0B', bg: '#060D1F', text: '#F8FAFC' },
    modern: { primary: '#2563EB', accent: '#38BDF8', bg: '#0B1220', text: '#F8FAFC' },
    vibrant: { primary: '#E11D48', accent: '#FBBF24', bg: '#16081F', text: '#FFFFFF' },
    elegant: { primary: '#B45309', accent: '#FDE68A', bg: '#0F0D0A', text: '#FFFBEB' },
    tech: { primary: '#0EA5E9', accent: '#22D3EE', bg: '#040914', text: '#F1F5F9' },
  };
  const d = defaults[themeStyle];

  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim().slice(0, 90)
      : fallbackTitle.trim().slice(0, 90) || 'Affiche BLANCH IA';
  const subtitle = typeof raw.subtitle === 'string' ? raw.subtitle.trim().slice(0, 140) : undefined;
  const badge = typeof raw.badge === 'string' ? raw.badge.trim().slice(0, 42) : undefined;
  const dateTime =
    typeof (raw.date_time ?? raw.dateTime) === 'string'
      ? String(raw.date_time ?? raw.dateTime).trim().slice(0, 80)
      : undefined;
  const location = typeof raw.location === 'string' ? raw.location.trim().slice(0, 90) : undefined;
  const cta = typeof raw.cta === 'string' ? raw.cta.trim().slice(0, 48) : undefined;
  const contact = typeof raw.contact === 'string' ? raw.contact.trim().slice(0, 80) : undefined;

  const rawHighlights = raw.highlights;
  const highlights = Array.isArray(rawHighlights)
    ? rawHighlights
        .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
        .map((h) => h.trim().slice(0, 72))
        .slice(0, 4)
    : undefined;

  return {
    themeStyle,
    title,
    subtitle: subtitle || undefined,
    badge: badge || undefined,
    dateTime: dateTime || undefined,
    location: location || undefined,
    highlights: highlights && highlights.length > 0 ? highlights : undefined,
    cta: cta || undefined,
    contact: contact || undefined,
    primaryColor: sanitizeHexColor(raw.primary_color ?? raw.primaryColor, d.primary),
    accentColor: sanitizeHexColor(raw.accent_color ?? raw.accentColor, d.accent),
    bgColor: sanitizeHexColor(raw.bg_color ?? raw.bgColor, d.bg),
    textColor: sanitizeHexColor(raw.text_color ?? raw.textColor, d.text),
  };
}

/**
 * Strictly sanitizes AI-generated SVG markup for logos:
 * strips scripts, foreignObject, embeds, inline event handlers, and external URLs.
 */
export function sanitizeSvgMarkup(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;

  // Extract from ```svg ... ``` fence if present
  const fenced = raw.match(/```(?:svg|xml)?\s*([\s\S]*?)```/i);
  const source = fenced ? fenced[1].trim() : raw.trim();
  const match = source.match(/<svg\b[\s\S]*?<\/svg>/i);
  if (!match) return null;

  let svg = match[0];

  // Remove dangerous elements completely
  svg = svg
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe\b[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[\s\S]*?<\/object>/gi, '')
    .replace(/<embed\b[\s\S]*?\/?>/gi, '')
    .replace(/<image\b[\s\S]*?\/?>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, (block) =>
      /@import|url\s*\(\s*['"]?https?:/i.test(block) ? '' : block
    );

  // Strip event handlers and javascript:/data:/http(s): links
  svg = svg
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript:|https?:|\/\/)[^"]*"|'\s*(?:javascript:|https?:|\/\/)[^']*')/gi, '')
    .replace(/url\s*\(\s*['"]?\s*(?:https?:|\/\/|javascript:)[^)]*\)/gi, 'none');

  // Ensure xmlns is declared
  if (!/\bxmlns\s*=/i.test(svg.slice(0, 220))) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  // Ensure viewBox is declared
  if (!/\bviewBox\s*=/i.test(svg.slice(0, 260))) {
    svg = svg.replace(/<svg\b/i, '<svg viewBox="0 0 512 512"');
  }

  if (svg.length < 60 || svg.length > 48_000) return null;
  return svg;
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function wrapTextLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.slice(0, maxCharsPerLine);
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines.length > 0 ? lines : [text.slice(0, maxCharsPerLine)];
}

/**
 * Deterministic crisp SVG poster/flyer generator (print-ready typography, zero garbled AI text).
 * Works across 9:16 (Story/TikTok/WhatsApp), 1:1 (Instagram/Facebook), and 16:9 (YouTube/Banner).
 */
export function buildPosterSvg(data: PosterDesignData, aspectRatio: SvgAspectRatio = '9:16'): string {
  const dims =
    aspectRatio === '9:16'
      ? { w: 1080, h: 1920 }
      : aspectRatio === '16:9'
        ? { w: 1920, h: 1080 }
        : { w: 1080, h: 1080 };

  const { w, h } = dims;
  const cx = w / 2;
  const isWide = aspectRatio === '16:9';
  const isTall = aspectRatio === '9:16';

  const bg = escapeXml(sanitizeHexColor(data.bgColor, '#060D1F'));
  const primary = escapeXml(sanitizeHexColor(data.primaryColor, '#1D4ED8'));
  const accent = escapeXml(sanitizeHexColor(data.accentColor, '#F59E0B'));
  const textCol = escapeXml(sanitizeHexColor(data.textColor, '#F8FAFC'));

  const padX = isWide ? 126 : 84;
  const cardTop = isTall ? 170 : isWide ? 78 : 84;
  const cardBottom = h - (isTall ? 170 : isWide ? 78 : 84);
  const cardH = cardBottom - cardTop;

  const badgeText = data.badge ? data.badge.toUpperCase() : '';
  const titleFontSize = isTall ? 88 : isWide ? 92 : 70;
  const titleMaxChars = isTall ? 17 : isWide ? 26 : 19;
  const titleLines = wrapTextLines(data.title, titleMaxChars, isWide ? 2 : 3);
  const titleLineH = Math.round(titleFontSize * 1.14);

  const subFontSize = isTall ? 38 : isWide ? 39 : 30;
  const subMaxChars = isTall ? 34 : isWide ? 50 : 38;
  const subLines = data.subtitle ? wrapTextLines(data.subtitle, subMaxChars, 2) : [];

  const metaParts: string[] = [];
  if (data.dateTime) metaParts.push(data.dateTime);
  if (data.location) metaParts.push(data.location);

  // Vertical layout cursors
  let y = isTall ? 330 : isWide ? 225 : 210;
  const els: string[] = [];

  if (badgeText) {
    const bw = Math.min(w - padX * 2 - 40, Math.max(isWide ? 320 : 220, badgeText.length * (isWide ? 26 : 18) + (isWide ? 96 : 64)));
    const bh = isWide ? 66 : 56;
    els.push(
      `<rect x="${cx - bw / 2}" y="${y - bh / 2}" width="${bw}" height="${bh}" rx="${bh / 2}" fill="${accent}" fill-opacity="0.18" stroke="${accent}" stroke-width="${isWide ? 3 : 2.5}"/>`,
      `<text x="${cx}" y="${y + (isWide ? 10 : 9)}" text-anchor="middle" fill="${accent}" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="${isWide ? 29 : 24}" font-weight="800" letter-spacing="${isWide ? 4 : 3}">${escapeXml(badgeText)}</text>`
    );
    y += isTall ? 130 : isWide ? 128 : 106;
  } else {
    y += isTall ? 70 : isWide ? 54 : 50;
  }

  // Title
  titleLines.forEach((line, idx) => {
    els.push(
      `<text x="${cx}" y="${y + idx * titleLineH}" text-anchor="middle" fill="${textCol}" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="${titleFontSize}" font-weight="900" letter-spacing="-1">${escapeXml(line)}</text>`
    );
  });
  y += titleLines.length * titleLineH + (isTall ? 34 : isWide ? 20 : 24);

  // Accent divider bar
  const divW = isTall ? 180 : isWide ? 210 : 140;
  els.push(`<rect x="${cx - divW / 2}" y="${y - 10}" width="${divW}" height="${isWide ? 10 : 7}" rx="5" fill="url(#accentGrad)"/>`);
  y += isTall ? 56 : isWide ? 54 : 44;

  // Subtitle
  subLines.forEach((line, idx) => {
    els.push(
      `<text x="${cx}" y="${y + idx * Math.round(subFontSize * 1.32)}" text-anchor="middle" fill="${textCol}" fill-opacity="0.86" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="${subFontSize}" font-weight="500">${escapeXml(line)}</text>`
    );
  });
  if (subLines.length > 0) {
    y += subLines.length * Math.round(subFontSize * 1.32) + (isTall ? 56 : isWide ? 40 : 36);
  }

  // Date & location card
  if (metaParts.length > 0) {
    const boxW = Math.min(w - padX * 2 - 48, isWide ? 1280 : 780);
    const boxH = metaParts.length === 2 ? (isTall ? 156 : isWide ? 142 : 124) : (isTall ? 92 : isWide ? 102 : 70);
    els.push(
      `<rect x="${cx - boxW / 2}" y="${y}" width="${boxW}" height="${boxH}" rx="${isWide ? 30 : 22}" fill="#FFFFFF" fill-opacity="0.07" stroke="${accent}" stroke-opacity="0.45" stroke-width="${isWide ? 3 : 2}"/>`
    );
    metaParts.forEach((part, idx) => {
      const py =
        metaParts.length === 2
          ? y + boxH * (idx === 0 ? 0.4 : 0.75)
          : y + boxH * 0.6;
      const fs = isTall ? 33 : isWide ? 34 : 27;
      els.push(
        `<text x="${cx}" y="${py}" text-anchor="middle" fill="${idx === 0 ? accent : textCol}" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="${fs}" font-weight="${idx === 0 ? '800' : '600'}">${escapeXml(part)}</text>`
      );
    });
    y += boxH + (isTall ? 68 : isWide ? 42 : 44);
  }

  // Highlights bullets
  if (data.highlights && data.highlights.length > 0 && !isWide) {
    const items = data.highlights.slice(0, isTall ? 4 : 3);
    const hFs = isTall ? 31 : 25;
    const hStep = isTall ? 66 : 50;
    items.forEach((item, idx) => {
      const hy = y + idx * hStep;
      els.push(
        `<circle cx="${cx - 260}" cy="${hy - 9}" r="8" fill="${accent}"/>`,
        `<text x="${cx - 236}" y="${hy}" text-anchor="start" fill="${textCol}" fill-opacity="0.92" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="${hFs}" font-weight="600">${escapeXml(item)}</text>`
      );
    });
    y += items.length * hStep + 34;
  } else if (data.highlights && data.highlights.length > 0 && isWide) {
    const line = data.highlights.slice(0, 3).join('  •  ');
    els.push(
      `<text x="${cx}" y="${y + 18}" text-anchor="middle" fill="${textCol}" fill-opacity="0.9" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="33" font-weight="600">${escapeXml(line)}</text>`
    );
    y += 68;
  }

  // CTA button positioned gracefully near the bottom of the inner frame
  const footerY = cardBottom - (isTall ? 92 : isWide ? 66 : 66);
  if (data.cta) {
    const ctaText = data.cta.toUpperCase();
    const ctaW = Math.min(w - padX * 2 - 80, Math.max(isWide ? 480 : 320, ctaText.length * (isWide ? 30 : 20) + (isWide ? 140 : 96)));
    const ctaH = isTall ? 88 : isWide ? 84 : 70;
    const ctaY = footerY - (data.contact ? (isTall ? 156 : isWide ? 146 : 118) : (isTall ? 88 : isWide ? 98 : 66));
    els.push(
      `<rect x="${cx - ctaW / 2}" y="${ctaY}" width="${ctaW}" height="${ctaH}" rx="${ctaH / 2}" fill="url(#accentGrad)"/>`,
      `<text x="${cx}" y="${ctaY + ctaH / 2 + (isWide ? 12 : 11)}" text-anchor="middle" fill="#060D1F" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="${isTall ? 30 : isWide ? 33 : 25}" font-weight="900" letter-spacing="${isWide ? 2 : 1.5}">${escapeXml(ctaText)}</text>`
    );
  }

  if (data.contact) {
    els.push(
      `<text x="${cx}" y="${footerY}" text-anchor="middle" fill="${textCol}" fill-opacity="0.82" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif" font-size="${isTall ? 28 : isWide ? 30 : 23}" font-weight="600">${escapeXml(data.contact)}</text>`
    );
  }

  // Subtle decorative motifs per style
  const glowA =
    data.themeStyle === 'elegant'
      ? `<circle cx="${w * 0.85}" cy="${h * 0.14}" r="${w * 0.36}" fill="${primary}" fill-opacity="0.28"/>`
      : `<circle cx="${w * 0.14}" cy="${h * 0.16}" r="${w * 0.38}" fill="${primary}" fill-opacity="0.34"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <defs>
    <linearGradient id="bgGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bg}"/>
      <stop offset="55%" stop-color="${primary}" stop-opacity="0.52"/>
      <stop offset="100%" stop-color="${bg}"/>
    </linearGradient>
    <linearGradient id="accentGrad" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${accent}"/>
      <stop offset="100%" stop-color="${primary}"/>
    </linearGradient>
    <radialGradient id="spot" cx="50%" cy="32%" r="60%">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="${bg}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="${bg}"/>
  <rect width="${w}" height="${h}" fill="url(#bgGrad)" fill-opacity="0.82"/>
  ${glowA}
  <circle cx="${w * 0.88}" cy="${h * 0.86}" r="${w * 0.42}" fill="${accent}" fill-opacity="0.22"/>
  <rect width="${w}" height="${h}" fill="url(#spot)"/>
  <rect x="${padX - 24}" y="${cardTop}" width="${w - (padX - 24) * 2}" height="${cardH}" rx="40" fill="${bg}" fill-opacity="0.36" stroke="${accent}" stroke-opacity="0.38" stroke-width="3"/>
  <rect x="${padX - 10}" y="${cardTop + 14}" width="${w - (padX - 10) * 2}" height="${cardH - 28}" rx="32" fill="none" stroke="${textCol}" stroke-opacity="0.14" stroke-width="1.5"/>
  <path d="M 0 ${h - 90} Q ${w * 0.5} ${h - 150} ${w} ${h - 60} L ${w} ${h} L 0 ${h} Z" fill="${primary}" fill-opacity="0.22"/>
  ${els.join('\n  ')}
</svg>`;
}
