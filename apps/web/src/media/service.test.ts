// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { File as NodeFile } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaKind, MediaUploadResponse } from '@bothy/shared';
import {
  NONCE_BYTES,
  TAG_BYTES,
  base64ToBytes,
} from '@bothy/shared/crypto';
import { parseEnvelope } from '@bothy/shared/envelope';

import { buildMediaEnvelope } from '../messages/build';
import { decryptMediaBytes } from './encrypt';
import type { ProcessedAttachment } from './process';
import {
  MediaPipelineError,
  prepareAttachment,
  uploadProcessedAttachment,
} from './service';

interface RecordedUpload {
  readonly id: string;
  readonly kind: MediaKind;
  readonly bytes: Uint8Array;
}

function createApi(echoDelta = 0): {
  readonly uploads: RecordedUpload[];
  uploadMedia(kind: MediaKind, bytes: Uint8Array): Promise<MediaUploadResponse>;
} {
  const uploads: RecordedUpload[] = [];

  return {
    uploads,
    async uploadMedia(
      kind: MediaKind,
      bytes: Uint8Array,
    ): Promise<MediaUploadResponse> {
      const id = crypto.randomUUID();
      uploads.push({ id, kind, bytes: new Uint8Array(bytes) });
      return { id, bytes: bytes.length + echoDelta };
    },
  };
}

function imageAttachment(): ProcessedAttachment {
  return {
    main: {
      kind: 'image',
      bytes: new Uint8Array([1, 2, 3, 4, 5]),
      mime: 'image/png',
      width: 800,
      height: 600,
    },
    thumb: {
      kind: 'thumb',
      bytes: new Uint8Array([9, 8, 7]),
      mime: 'image/webp',
      width: 512,
      height: 384,
    },
  };
}

describe('uploadProcessedAttachment', () => {
  it('uploads main and thumbnail separately with distinct keys', async () => {
    const api = createApi();
    const processed = imageAttachment();

    const media = await uploadProcessedAttachment(processed, api);

    expect(api.uploads.map((upload) => upload.kind)).toEqual(['image', 'thumb']);
    expect(media.bytes).toBe(api.uploads[0]?.bytes.length);
    expect(media.thumb?.bytes).toBe(api.uploads[1]?.bytes.length);
    expect(media.key).not.toBe(media.thumb?.key);
    expect(media.thumb?.id).toBe(api.uploads[1]?.id);

    const mainKey = base64ToBytes(media.key);
    const thumbKey = base64ToBytes(media.thumb?.key ?? '');
    if (mainKey === null || thumbKey === null) {
      throw new Error('expected base64 keys');
    }

    const mainUpload = api.uploads[0];
    const thumbUpload = api.uploads[1];
    if (mainUpload === undefined || thumbUpload === undefined) {
      throw new Error('expected two uploads');
    }

    await expect(
      decryptMediaBytes(mainKey, mainUpload.bytes),
    ).resolves.toEqual(processed.main.bytes);
    await expect(
      decryptMediaBytes(thumbKey, thumbUpload.bytes),
    ).resolves.toEqual(processed.thumb?.bytes);

    const envelope = buildMediaEnvelope({
      channelId: 4,
      senderId: 2,
      media,
    });
    const parsed = parseEnvelope(envelope);
    expect(parsed.media).toEqual(media);
  });

  it('encrypts the same plaintext to different ciphertext for each blob', async () => {
    const api = createApi();
    const processed = imageAttachment();

    await uploadProcessedAttachment(processed, api);

    const mainUpload = api.uploads[0];
    const thumbUpload = api.uploads[1];
    if (mainUpload === undefined || thumbUpload === undefined) {
      throw new Error('expected two uploads');
    }
    expect(mainUpload.bytes).not.toEqual(thumbUpload.bytes);
  });

  it('omits the thumbnail for a video', async () => {
    const api = createApi();
    const processed: ProcessedAttachment = {
      main: {
        kind: 'video',
        bytes: new Uint8Array([4, 5, 6]),
        mime: 'video/webm',
        width: 0,
        height: 0,
      },
      thumb: null,
    };

    const media = await uploadProcessedAttachment(processed, api);

    expect(api.uploads.map((upload) => upload.kind)).toEqual(['video']);
    expect(media).toEqual({
      id: api.uploads[0]?.id,
      key: media.key,
      mime: 'video/webm',
      bytes: 3 + 1 + NONCE_BYTES + TAG_BYTES,
      width: 0,
      height: 0,
    });
    expect(media.thumb).toBeUndefined();
  });

  it('rejects when the server echoes a different ciphertext length', async () => {
    const api = createApi(1);

    await expect(
      uploadProcessedAttachment(imageAttachment(), api),
    ).rejects.toBeInstanceOf(MediaPipelineError);
    await expect(
      uploadProcessedAttachment(imageAttachment(), api),
    ).rejects.toMatchObject({ code: 'upload_mismatch' });
  });
});

describe('prepareAttachment', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('processes a video file and uploads it', async () => {
    // jsdom's File lacks `arrayBuffer`; the processor uses that standard method.
    vi.stubGlobal('File', NodeFile);
    const api = createApi();
    const file = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', {
      type: 'video/mp4',
    });

    const media = await prepareAttachment(file, api);

    expect(api.uploads.map((upload) => upload.kind)).toEqual(['video']);
    expect(media).toMatchObject({
      mime: 'video/mp4',
      width: 0,
      height: 0,
    });
    expect(media.thumb).toBeUndefined();
  });
});
