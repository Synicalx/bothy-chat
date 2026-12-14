// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { MediaKind, MediaUploadResponse } from '@bothy/shared';
import { bytesToBase64 } from '@bothy/shared/crypto';
import type { EnvelopeMedia, EnvelopeThumb } from '@bothy/shared/envelope';

import { uploadMedia } from '../api/endpoints';
import { encryptMediaBytes } from './encrypt';
import { processAttachment } from './process';
import type { ProcessedAttachment, ProcessedBlob } from './process';

/**
 * Upload pipeline: process a picked file locally, encrypt every blob with its
 * own fresh key, upload the ciphertext, and return the envelope metadata the
 * message needs. The server only ever stores opaque `0x01` blobs.
 */

export interface MediaUploadApi {
  uploadMedia(kind: MediaKind, bytes: Uint8Array): Promise<MediaUploadResponse>;
}

const endpointsApi: MediaUploadApi = { uploadMedia };

export type MediaPipelineErrorCode = 'upload_mismatch';

const PIPELINE_ERROR_MESSAGES: Record<MediaPipelineErrorCode, string> = {
  upload_mismatch: 'Uploaded media length did not match the ciphertext',
};

/**
 * A server contract violation: the echoed ciphertext length disagrees with the
 * bytes that were sent. API and network errors are left untouched and propagate.
 */
export class MediaPipelineError extends Error {
  readonly code: MediaPipelineErrorCode;

  constructor(code: MediaPipelineErrorCode) {
    super(PIPELINE_ERROR_MESSAGES[code]);
    this.name = 'MediaPipelineError';
    this.code = code;
  }
}

interface UploadedBlob {
  readonly id: string;
  readonly key: string;
  readonly bytes: number;
}

async function uploadEncryptedBlob(
  blob: ProcessedBlob,
  kind: MediaKind,
  api: MediaUploadApi,
): Promise<UploadedBlob> {
  // A fresh key per blob. A thumbnail never shares its main image's key.
  const encrypted = await encryptMediaBytes(blob.bytes);
  const uploaded = await api.uploadMedia(kind, encrypted.ciphertext);

  if (uploaded.bytes !== encrypted.ciphertext.length) {
    throw new MediaPipelineError('upload_mismatch');
  }

  return {
    id: uploaded.id,
    key: bytesToBase64(encrypted.key),
    bytes: uploaded.bytes,
  };
}

/**
 * Uploads a processed attachment. The main blob uses the image or video kind;
 * the thumbnail is a separate upload under the thumb kind. The envelope keys are
 * base64 of the 32-byte per-file keys.
 */
export async function uploadProcessedAttachment(
  processed: ProcessedAttachment,
  api: MediaUploadApi,
): Promise<EnvelopeMedia> {
  const main = await uploadEncryptedBlob(
    processed.main,
    processed.main.kind === 'video' ? 'video' : 'image',
    api,
  );

  let thumb: EnvelopeThumb | undefined;
  if (processed.thumb !== null) {
    const uploaded = await uploadEncryptedBlob(processed.thumb, 'thumb', api);
    thumb = {
      id: uploaded.id,
      key: uploaded.key,
      mime: processed.thumb.mime,
      bytes: uploaded.bytes,
      width: processed.thumb.width,
      height: processed.thumb.height,
    };
  }

  return {
    id: main.id,
    key: main.key,
    mime: processed.main.mime,
    bytes: main.bytes,
    width: processed.main.width,
    height: processed.main.height,
    ...(thumb === undefined ? {} : { thumb }),
  };
}

/** Process then upload one picked file. */
export async function prepareAttachment(
  file: File,
  api: MediaUploadApi = endpointsApi,
): Promise<EnvelopeMedia> {
  return uploadProcessedAttachment(await processAttachment(file), api);
}
