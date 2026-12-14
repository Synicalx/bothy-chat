// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IMAGE_MAX_EDGE_PX,
  IMAGE_QUALITY,
  MAX_UPLOAD_BYTES,
  THUMB_MAX_EDGE_PX,
  THUMB_QUALITY,
} from '@bothy/shared/config';

import {
  MediaProcessingError,
  planMedia,
  processAttachment,
} from './process';

const MB = 1_024 * 1_024;

class FakeBitmap {
  readonly width: number;
  readonly height: number;
  closed = false;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }

  close(): void {
    this.closed = true;
  }
}

interface EncodeOptions {
  readonly type?: string;
  readonly quality?: number;
}

class FakeOffscreenCanvas {
  static instances: FakeOffscreenCanvas[] = [];
  static outputBytes = 1_024;

  static reset(): void {
    FakeOffscreenCanvas.instances = [];
    FakeOffscreenCanvas.outputBytes = 1_024;
  }

  readonly initialWidth: number;
  readonly initialHeight: number;
  readonly drawImage = vi.fn();
  options: EncodeOptions | null = null;
  width: number;
  height: number;

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.initialWidth = width;
    this.initialHeight = height;
    FakeOffscreenCanvas.instances.push(this);
  }

  getContext(type: string): { readonly drawImage: () => void } | null {
    return type === '2d' ? { drawImage: this.drawImage } : null;
  }

  async convertToBlob(options?: EncodeOptions): Promise<Blob> {
    this.options = options ?? null;
    return new Blob([new Uint8Array(FakeOffscreenCanvas.outputBytes)], {
      type: options?.type ?? 'image/webp',
    });
  }
}

function stubBitmap(width: number, height: number): FakeBitmap {
  const bitmap = new FakeBitmap(width, height);
  vi.stubGlobal('createImageBitmap', async () => bitmap);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  return bitmap;
}

function imageFile(type: string, size: number): File {
  return new File([new Uint8Array(size)], 'attachment', { type });
}

async function expectCode(
  promise: Promise<unknown>,
  code: MediaProcessingError['code'],
): Promise<void> {
  await expect(promise).rejects.toBeInstanceOf(MediaProcessingError);
  await expect(promise).rejects.toMatchObject({ code });
}

beforeEach(() => {
  FakeOffscreenCanvas.reset();
  // jsdom's Blob/File lack `arrayBuffer`; production reads that standard
  // method. Node's implementations provide it for these tests.
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('planMedia', () => {
  it('accepts a 20MB image for downscaling', () => {
    expect(planMedia({ type: 'image/png', size: 20 * MB })).toEqual({
      action: 'image',
      downscale: true,
    });
  });

  it('accepts an image at the cap without downscaling', () => {
    expect(planMedia({ type: 'image/jpeg', size: MAX_UPLOAD_BYTES })).toEqual({
      action: 'image',
      downscale: false,
    });
  });

  it('rejects an 11MB video as too large', () => {
    expect(planMedia({ type: 'video/mp4', size: 11 * MB })).toEqual({
      error: 'video_too_large',
    });
  });

  it('accepts a video under the cap', () => {
    expect(planMedia({ type: 'video/webm', size: 9 * MB })).toEqual({
      action: 'video',
    });
  });

  it('rejects an unknown MIME type', () => {
    expect(planMedia({ type: 'application/pdf', size: 1_024 })).toEqual({
      error: 'unsupported_type',
    });
  });

  it('treats every documented image type as an image', () => {
    for (const type of [
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/avif',
      'image/gif',
    ]) {
      expect(planMedia({ type, size: 1 })).toEqual({
        action: 'image',
        downscale: false,
      });
    }
  });

  it('treats the documented video types as video', () => {
    for (const type of ['video/mp4', 'video/webm', 'video/quicktime']) {
      expect(planMedia({ type, size: 1 })).toEqual({ action: 'video' });
    }
  });
});

describe('processAttachment images', () => {
  it('keeps the original under-cap bytes and always makes a WebP thumbnail', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const file = new File([bytes], 'animation.gif', { type: 'image/gif' });
    const bitmap = stubBitmap(1_024, 768);

    const result = await processAttachment(file);

    expect(result.main).toEqual({
      kind: 'image',
      bytes,
      mime: 'image/gif',
      width: 1_024,
      height: 768,
    });
    expect(result.thumb).not.toBeNull();
    expect(result.thumb).toMatchObject({
      kind: 'thumb',
      mime: 'image/webp',
      width: 512,
      height: 384,
    });
    expect(result.thumb?.bytes).toHaveLength(1_024);
    expect(bitmap.closed).toBe(true);

    expect(FakeOffscreenCanvas.instances).toHaveLength(1);
    const [canvas] = FakeOffscreenCanvas.instances;
    expect(canvas).toMatchObject({ initialWidth: 512, initialHeight: 384 });
    expect(canvas?.options).toEqual({ type: 'image/webp', quality: THUMB_QUALITY });
  });

  it('downscales an over-cap image to the image edge limit as WebP', async () => {
    const file = imageFile('image/png', MAX_UPLOAD_BYTES + 1);
    const bitmap = stubBitmap(3_000, 1_500);
    FakeOffscreenCanvas.outputBytes = 4_096;

    const result = await processAttachment(file);

    expect(result.main).toEqual({
      kind: 'image',
      bytes: expect.any(Uint8Array),
      mime: 'image/webp',
      width: IMAGE_MAX_EDGE_PX,
      height: 1_024,
    });
    expect(result.main.bytes.length).toBe(4_096);
    expect(result.thumb).toMatchObject({
      width: THUMB_MAX_EDGE_PX,
      height: 256,
    });
    expect(bitmap.closed).toBe(true);

    expect(
      FakeOffscreenCanvas.instances.map((canvas) => ({
        width: canvas.initialWidth,
        height: canvas.initialHeight,
        quality: canvas.options?.quality,
      })),
    ).toEqual([
      { width: 512, height: 256, quality: THUMB_QUALITY },
      { width: 2_048, height: 1_024, quality: IMAGE_QUALITY },
    ]);
  });

  it('rejects when the re-encoded main image is still over the cap', async () => {
    const file = imageFile('image/jpeg', MAX_UPLOAD_BYTES + 1);
    stubBitmap(4_000, 3_000);
    FakeOffscreenCanvas.outputBytes = MAX_UPLOAD_BYTES + 1;

    await expectCode(processAttachment(file), 'images_too_large');
  });

  it('reports a decode failure as processing_failed', async () => {
    const file = imageFile('image/png', 8);
    vi.stubGlobal('createImageBitmap', async () => {
      throw new Error('undecodable');
    });

    await expectCode(processAttachment(file), 'processing_failed');
  });
});

describe('processAttachment videos', () => {
  it('uploads the original bytes with zero dimensions and no thumbnail', async () => {
    const bytes = new Uint8Array([7, 8, 9]);
    const file = new File([bytes], 'clip.mp4', { type: 'video/mp4' });

    const result = await processAttachment(file);

    expect(result.main).toEqual({
      kind: 'video',
      bytes,
      mime: 'video/mp4',
      width: 0,
      height: 0,
    });
    expect(result.thumb).toBeNull();
  });

  it('rejects an over-cap video', async () => {
    const file = imageFile('video/mp4', 11 * MB);

    await expectCode(processAttachment(file), 'video_too_large');
  });
});

describe('processAttachment unsupported files', () => {
  it('rejects an unsupported MIME type', async () => {
    const file = new File([new Uint8Array([1])], 'notes.txt', {
      type: 'text/plain',
    });

    await expectCode(processAttachment(file), 'unsupported_type');
  });
});
