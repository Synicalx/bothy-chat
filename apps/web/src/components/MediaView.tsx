// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useState } from 'react';
import type { EnvelopeMedia, EnvelopeThumb } from '@bothy/shared/envelope';

import {
  loadMediaBlob,
  MediaLoadError,
  type MediaDescriptor,
} from '../media/cache';

/**
 * One encrypted attachment.
 *
 * The bytes live on the server as ciphertext. This component asks the media
 * cache to fetch and decrypt them, then hands the resulting `Blob` to an object
 * URL so an `<img>` or `<video>` can render it. Nothing here ever logs a key,
 * ciphertext, or plaintext.
 */

export interface MediaViewProps {
  readonly media: EnvelopeMedia;
  readonly loadMedia?: (descriptor: MediaDescriptor) => Promise<Blob>;
}

type MediaErrorCode = 'not_found' | 'network' | 'decrypt';

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly url: string }
  | { readonly status: 'error'; readonly code: MediaErrorCode };

function mainDescriptor(media: EnvelopeMedia): MediaDescriptor {
  return { id: media.id, key: media.key, mime: media.mime };
}

function thumbDescriptor(thumb: EnvelopeThumb): MediaDescriptor {
  return { id: thumb.id, key: thumb.key, mime: thumb.mime };
}

function canCreateObjectUrl(): boolean {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
}

function releaseObjectUrl(url: string): void {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

function errorCodeOf(error: unknown): MediaErrorCode {
  return error instanceof MediaLoadError ? error.code : 'network';
}

/**
 * Fetch and decrypt one descriptor into an object URL. A `null` descriptor
 * means "do not load yet" (the full-size view is closed). Every created URL is
 * revoked when the descriptor changes or the component unmounts.
 */
function useMediaUrl(
  descriptor: MediaDescriptor | null,
  loadMedia: (descriptor: MediaDescriptor) => Promise<Blob>,
): LoadState {
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  const id = descriptor === null ? null : descriptor.id;
  const key = descriptor === null ? null : descriptor.key;
  const mime = descriptor === null ? null : descriptor.mime;

  useEffect(() => {
    if (id === null || key === null || mime === null) {
      setState({ status: 'loading' });
      return;
    }

    if (!canCreateObjectUrl()) {
      setState({ status: 'error', code: 'network' });
      return;
    }

    let active = true;
    let url: string | null = null;
    setState({ status: 'loading' });

    void loadMedia({ id, key, mime })
      .then((blob) => {
        if (!active) {
          return;
        }
        url = URL.createObjectURL(blob);
        setState({ status: 'ready', url });
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        setState({ status: 'error', code: errorCodeOf(error) });
      });

    return () => {
      active = false;
      if (url !== null) {
        releaseObjectUrl(url);
      }
    };
  }, [id, key, mime, loadMedia]);

  return state;
}

function MediaErrorView({ code }: { readonly code: MediaErrorCode }) {
  if (code === 'not_found') {
    return (
      <span className="message-media-expired" role="img" aria-label="Media expired">
        Media expired
      </span>
    );
  }
  if (code === 'decrypt') {
    return (
      <span
        className="message-media-error"
        role="img"
        aria-label="Unable to decrypt media"
      >
        Unable to decrypt media
      </span>
    );
  }
  return (
    <span className="message-media-error" role="status">
      Media unavailable
    </span>
  );
}

function LoadingMedia() {
  return (
    <span className="message-media-loading" role="status">
      Loading media…
    </span>
  );
}

export function MediaView({ media, loadMedia = loadMediaBlob }: MediaViewProps) {
  const isImage = media.mime.startsWith('image/');
  const isVideo = media.mime.startsWith('video/');
  const thumb = isImage ? (media.thumb ?? null) : null;

  // The inline preview is the thumbnail when there is one, otherwise the file
  // itself. The full-size view always loads the original blob on demand.
  const preview = useMediaUrl(
    thumb !== null ? thumbDescriptor(thumb) : mainDescriptor(media),
    loadMedia,
  );

  const [open, setOpen] = useState(false);
  const full = useMediaUrl(open ? mainDescriptor(media) : null, loadMedia);

  if (!isImage && !isVideo) {
    return (
      <span className="message-media-error" role="status">
        Media unavailable
      </span>
    );
  }

  if (preview.status === 'loading') {
    return <LoadingMedia />;
  }

  if (preview.status === 'error') {
    return <MediaErrorView code={preview.code} />;
  }

  if (isVideo) {
    return (
      <video
        className="message-media-video"
        controls
        preload="metadata"
        src={preview.url}
      />
    );
  }

  // Use the real dimensions from the envelope (or the thumbnail's), never a
  // hardcoded placeholder, so the timeline does not jump while loading.
  const width = thumb !== null ? thumb.width : media.width;
  const height = thumb !== null ? thumb.height : media.height;

  return (
    <>
      <button
        type="button"
        className="message-media-button"
        aria-label="Open image"
        onClick={() => setOpen(true)}
      >
        <img
          className="message-media-image"
          alt="image"
          width={width}
          height={height}
          src={preview.url}
        />
      </button>

      {open && (
        <div
          className="media-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Image"
        >
          <div className="media-overlay-content">
            {full.status === 'loading' && <LoadingMedia />}
            {full.status === 'error' && <MediaErrorView code={full.code} />}
            {full.status === 'ready' && (
              <img
                className="message-media-full"
                alt="image"
                width={media.width}
                height={media.height}
                src={full.url}
              />
            )}
            <button
              type="button"
              className="button-secondary media-overlay-close"
              onClick={() => setOpen(false)}
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}
