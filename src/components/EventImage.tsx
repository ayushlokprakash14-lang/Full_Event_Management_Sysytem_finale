import { useState } from 'react';
import { Calendar } from 'lucide-react';

interface EventImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
}

export function EventImage({ src, alt, className = 'w-full h-full object-cover' }: EventImageProps) {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-gradient-to-br from-[#111A30] via-[#0D1322] to-[#171C36] text-slate-400 p-6 ${className}`}
        aria-label={alt}
      >
        <Calendar className="w-8 h-8 text-indigo-400/70 mb-2" />
        <span className="text-xs font-medium text-slate-400 text-center line-clamp-2 max-w-[200px]">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
