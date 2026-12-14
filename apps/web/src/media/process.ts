// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import {
  IMAGE_MAX_EDGE_PX,
  IMAGE_QUALITY,
  MAX_UPLOAD_BYTES,
  THUMB_MAX_EDGE_PX,
  THUMB_QUALITY,
} from '@bothy/shared/config';

/**
 * Client-side media planning and processing. It runs entirely in the browser:
 * the file is decoded, scaled, and re-encoded locally, and only the encrypted
 * result ever reaches the network.
 *
 * The planner is pure so size and type decisions are unit-testable without a
 * canvas. `processAttachment` is the browser-only path that uses
 * `createImageBitmap` and either an `OffscreenCanvas` or a document canvas.
 */

const IMAGE_TYPES: ReadonlySet<string> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/gif',
]);

const VIDEO_TYPES: ReadonlySet<string> = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

const WEBP_MIME = 'image/webp';

export type MediaPlan =
  | { readonly action: 'image'; readonly downscale: boolean }
  | { readonly action: 'video' }
  | { readonly error: 'unsupported_type' | 'video_too_large' };

/**
 * Decides what to do with a picked file before any decoding. Images at or under
 * the upload cap keep their bytes (which preserves GIF animation); larger
 * images are re-encoded down to the image edge limit. Videos are sent as-is
 * when they fit and rejected when they do not. Anything else is unsupported.
 */
export function planMedia(input: { type: string; size: number }): MediaPlan {
  if (IMAGE_TYPES.has(input.type)) {
    return { action: 'image', downscale: input.size > MAX_UPLOAD_BYTES };
  }

  if (VIDEO_TYPES.has(input.type)) {
    return input.size > MAX_UPLOAD_BYTES
      ? { error: 'video_too_large' }
      : { action: 'video' };
  }

  return { error: 'unsupported_type' };
}

export interface ProcessedBlob {
  readonly kind: 'image' | 'thumb' | 'video';
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly width: number;
  readonly height: number;
}

export interface ProcessedAttachment {
  readonly main: ProcessedBlob;
  readonly thumb: ProcessedBlob | null;
}

export type MediaProcessingErrorCode =
  | 'unsupported_type'
  | 'images_too_large'
  | 'video_too_large'
  | 'processing_failed';

const ERROR_MESSAGES: Record<MediaProcessingErrorCode, string> = {
  unsupported_type: 'Unsupported media type',
  images_too_large: 'Image is too large to process',
  video_too_large: 'Video is larger than the upload limit',
  processing_failed: 'Media processing failed',
};

export class MediaProcessingError extends Error {
  readonly code: MediaProcessingErrorCode;

  constructor(code: MediaProcessingErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'MediaProcessingError';
    this.code = code;
  }
}

interface Dimensions {
  readonly width: number;
  readonly height: number;
}

/** Fits inside `maxEdge` on the longest side. Never upscales. */
function fitWithin(width: number, height: number, maxEdge: number): Dimensions {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width, height };
  }

  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

async function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

async function decodeImage(file: File): Promise<ImageBitmap> {
  if (typeof createImageBitmap !== 'function') {
    throw new MediaProcessingError('processing_failed');
  }

  try {
    return await createImageBitmap(file);
  } catch {
    // A corrupt or undecodable image is a processing failure, not a type error.
    throw new MediaProcessingError('processing_failed');
  }
}

/**
 * Draws the decoded bitmap into a canvas at the requested size and encodes it
 * as WebP. `OffscreenCanvas` is preferred; the document canvas is the fallback
 * for browsers that lack it. Canvas resources are released in `finally`.
 */
async function encodeWebp(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<Blob> {
  let encoded: Blob | null = null;

  if (typeof OffscreenCanvas === 'function') {
    const canvas = new OffscreenCanvas(width, height);
    try {
      const context = canvas.getContext('2d');
      if (context === null) {
        throw new MediaProcessingError('processing_failed');
      }
      context.drawImage(bitmap, 0, 0, width, height);
      encoded = await canvas.convertToBlob({ type: WEBP_MIME, quality });
    } catch (error) {
      if (error instanceof MediaProcessingError) {
        throw error;
      }
      throw new MediaProcessingError('processing_failed');
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } else if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      const context = canvas.getContext('2d');
      if (context === null) {
        throw new MediaProcessingError('processing_failed');
      }
      context.drawImage(bitmap, 0, 0, width, height);
      encoded = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, WEBP_MIME, quality);
      });
    } catch (error) {
      if (error instanceof MediaProcessingError) {
        throw error;
      }
      throw new MediaProcessingError('processing_failed');
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  } else {
    throw new MediaProcessingError('processing_failed');
  }

  if (encoded === null) {
    throw new MediaProcessingError('processing_failed');
  }
  return encoded;
}

async function processImage(file: File, downscale: boolean): Promise<ProcessedAttachment> {
  const bitmap = await decodeImage(file);

  try {
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;

    const thumbSize = fitWithin(sourceWidth, sourceHeight, THUMB_MAX_EDGE_PX);
    const thumbBlob = await encodeWebp(
      bitmap,
      thumbSize.width,
      thumbSize.height,
      THUMB_QUALITY,
    );
    const thumb: ProcessedBlob = {
      kind: 'thumb',
      bytes: await readBytes(thumbBlob),
      mime: WEBP_MIME,
      width: thumbSize.width,
      height: thumbSize.height,
    };

    let mainBlob: Blob = file;
    let mainMime = file.type;
    let mainWidth = sourceWidth;
    let mainHeight = sourceHeight;

    if (downscale) {
      const mainSize = fitWithin(sourceWidth, sourceHeight, IMAGE_MAX_EDGE_PX);
      mainBlob = await encodeWebp(
        bitmap,
        mainSize.width,
        mainSize.height,
        IMAGE_QUALITY,
      );
      mainMime = WEBP_MIME;
      mainWidth = mainSize.width;
      mainHeight = mainSize.height;
    }

    const mainBytes = await readBytes(mainBlob);
    if (mainBytes.length > MAX_UPLOAD_BYTES) {
      throw new MediaProcessingError('images_too_large');
    }

    return {
      main: {
        kind: 'image',
        bytes: mainBytes,
        mime: mainMime,
        width: mainWidth,
        height: mainHeight,
      },
      thumb,
    };
  } finally {
    bitmap.close();
  }
}

async function processVideo(file: File): Promise<ProcessedAttachment> {
  let bytes: Uint8Array;
  try {
    bytes = await readBytes(file);
  } catch {
    throw new MediaProcessingError('processing_failed');
  }

  return {
    main: {
      kind: 'video',
      bytes,
      mime: file.type,
      width: 0,
      height: 0,
    },
    thumb: null,
  };
}

/**
 * Turns a picked file into the plaintext blobs that will be encrypted and
 * uploaded. Never logs bytes, dimensions, or file content.
 */
export async function processAttachment(file: File): Promise<ProcessedAttachment> {
  const plan = planMedia({ type: file.type, size: file.size });

  if ('error' in plan) {
    throw new MediaProcessingError(plan.error);
  }

  return plan.action === 'video'
    ? processVideo(file)
    : processImage(file, plan.downscale);
}
