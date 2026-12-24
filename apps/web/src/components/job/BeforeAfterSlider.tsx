'use client';

import { useEffect, useState, type PointerEvent } from 'react';

import { messages } from '../../messages/id';
import { ChevronLeftIcon, ChevronRightIcon } from '../ui/Icons';
import { clampComparisonPosition, imageFormatLabel } from './image-viewer-state';

const sliderMessages = messages.job.imageViewer;

export interface BeforeAfterImage {
  url: string;
  name: string;
  mime: string;
  width?: number;
  height?: number;
  alt: string;
}

export interface BeforeAfterSliderProps {
  original: BeforeAfterImage;
  result: BeforeAfterImage;
}

function dimensions(image: BeforeAfterImage): string {
  return image.width !== undefined && image.height !== undefined
    ? `${image.width.toLocaleString('id-ID')} × ${image.height.toLocaleString('id-ID')} px`
    : sliderMessages.dimensionsUnavailable;
}

function ImageMeta({ image, label }: Readonly<{ image: BeforeAfterImage; label: string }>) {
  return <div className="image-compare-meta"><strong>{label}</strong><span>{dimensions(image)} · {imageFormatLabel(image.mime)}</span></div>;
}

export default function BeforeAfterSlider({ original, result }: Readonly<BeforeAfterSliderProps>) {
  const [position, setPosition] = useState(50);
  const [loaded, setLoaded] = useState({ original: false, result: false });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setPosition(50);
    setLoaded({ original: false, result: false });
    setFailed(false);
  }, [original.url, result.url]);

  function updatePosition(value: number): void {
    setPosition(clampComparisonPosition(value));
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>): void {
    if ((event.buttons & 1) !== 1) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    updatePosition(((event.clientX - bounds.left) / bounds.width) * 100);
  }

  const ready = loaded.original && loaded.result;
  return (
    <section className="image-compare" aria-labelledby="image-compare-title">
      <div className="image-viewer-heading">
        <div>
          <p className="eyebrow">{sliderMessages.compareTitle}</p>
          <h2 id="image-compare-title">{sliderMessages.compareHeading}</h2>
        </div>
        <span className="spec-pill image-compare-ratio" aria-hidden="true">
          {sliderMessages.originalLabel} {Math.round(position)}% · {sliderMessages.resultLabel} {Math.round(100 - position)}%
        </span>
      </div>

      <div className="image-compare-stage" onPointerMove={onPointerMove}>
        {!ready && !failed && <p className="image-compare-state" role="status">{sliderMessages.loading}</p>}
        {failed && <p className="image-compare-state" role="alert">{sliderMessages.loadFailed}</p>}
        <img className="image-compare-image image-compare-original" src={original.url} alt={original.alt} onLoad={() => setLoaded((current) => ({ ...current, original: true }))} onError={() => setFailed(true)} />
        <div className="image-compare-result" style={{ clipPath: `inset(0 0 0 ${position}%)` }} aria-hidden="true"><img className="image-compare-image" src={result.url} alt="" onLoad={() => setLoaded((current) => ({ ...current, result: true }))} onError={() => setFailed(true)} /></div>
        <span className="image-compare-label image-compare-label-original">{sliderMessages.originalLabel}</span>
        <span className="image-compare-label image-compare-label-result">{sliderMessages.resultLabel}</span>
        <input className="image-compare-range" type="range" min="0" max="100" step="1" value={position} onChange={(event) => updatePosition(Number(event.target.value))} aria-label={sliderMessages.sliderLabel} aria-valuetext={`${sliderMessages.originalLabel} ${position}%, ${sliderMessages.resultLabel} ${100 - position}%`} />
        <span className="image-compare-divider" style={{ left: `${position}%` }} aria-hidden="true">
          <span className="image-compare-handle">
            <ChevronLeftIcon size={15} />
            <ChevronRightIcon size={15} />
          </span>
        </span>
      </div>

      <div className="image-compare-metadata">
        <ImageMeta image={original} label={sliderMessages.originalLabel} />
        <ImageMeta image={result} label={sliderMessages.resultLabel} />
      </div>
      <p className="image-viewer-help">{sliderMessages.sliderHint}</p>
    </section>
  );
}
