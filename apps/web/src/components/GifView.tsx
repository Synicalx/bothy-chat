// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useState } from 'react';
import type { EnvelopeGif } from '@bothy/shared/envelope';

import { isAllowedGifMediaUrl } from '../gifs/klipy';

/**
 * One provider-hosted GIF inside the timeline.
 *
 * Replays the envelope's host allow-list at render time, so a crafted local row
 * cannot point an `<img>` at an arbitrary origin. A failed full-size load
 * falls back to the smaller preview; if that fails too, it shows a neutral
 * unavailable state.
 */

export interface GifViewProps {
  readonly gif: EnvelopeGif;
}

export function GifView({ gif }: GifViewProps) {
  const [usePreview, setUsePreview] = useState(false);
  const [failed, setFailed] = useState(false);

  const fullAllowed = isAllowedGifMediaUrl(gif.url);
  const previewAllowed = isAllowedGifMediaUrl(gif.previewUrl);

  if (failed || (!fullAllowed && !previewAllowed)) {
    return (
      <span
        className="message-gif-unavailable"
        role="img"
        aria-label="GIF unavailable"
      >
        GIF unavailable
      </span>
    );
  }

  const src = usePreview || !fullAllowed ? gif.previewUrl : gif.url;
  const canFallBack =
    !usePreview && fullAllowed && previewAllowed && gif.previewUrl !== gif.url;

  return (
    <img
      className="message-gif"
      src={src}
      alt={gif.title ?? 'GIF'}
      width={gif.width}
      height={gif.height}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => {
        if (canFallBack) {
          setUsePreview(true);
        } else {
          setFailed(true);
        }
      }}
    />
  );
}
