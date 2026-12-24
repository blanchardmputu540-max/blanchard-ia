import { useState } from 'react';

interface BrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandMarkProps['size']>, string> = {
  sm: 'w-8 h-8 rounded-lg',
  md: 'w-10 h-10 rounded-xl',
  lg: 'w-16 h-16 rounded-2xl',
};

const EMBLEM_URL = '/src/assets/images/blanchard_ai_emblem_1798055996676.jpg';

export function BrandMark({ size = 'md', className = '' }: BrandMarkProps) {
  const [imgError, setImgError] = useState(false);

  if (imgError) {
    return (
      <div
        className={`${SIZE_CLASSES[size]} ${className} bg-gradient-to-br from-[#2563EB] to-[#0A1429] border border-[#38BDF8]/40 flex items-center justify-center shrink-0 glow-blue`}
        aria-hidden="true"
      >
        <span className="font-display font-extrabold text-white tracking-tight text-sm">
          B
        </span>
      </div>
    );
  }

  return (
    <img
      src={EMBLEM_URL}
      alt="BLANCH NET IA"
      referrerPolicy="no-referrer"
      onError={() => setImgError(true)}
      className={`${SIZE_CLASSES[size]} ${className} object-cover border border-[#38BDF8]/30 shrink-0 glow-blue`}
    />
  );
}
