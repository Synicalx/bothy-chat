// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvelopeMedia } from '@bothy/shared/envelope';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';

import type { GifSearchResult } from '../gifs/klipy';
import { MediaProcessingError } from '../media/process';
import { makeEnvelopeGif, makeEnvelopeMedia } from '../test/chat-context';
import { Composer } from './Composer';

function setPointer(coarse: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }),
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function pickFile(container: HTMLElement, file: File): void {
  const input = container.querySelector('input[type="file"]');
  expect(input).not.toBeNull();
  fireEvent.change(input as HTMLInputElement, {
    target: { files: [file] },
  });
}

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;

beforeEach(() => {
  createObjectURL = vi.fn(() => 'blob:preview');
  revokeObjectURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL,
  });
});

afterEach(() => {
  Reflect.deleteProperty(window, 'matchMedia');
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

describe('Composer', () => {
  it('sends the exact text and clears the field, keeping focus', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const onSend = vi.fn(async () => undefined);

    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={onSend} />);

    const textarea = screen.getByLabelText('Message');
    await user.type(textarea, '  hello\nthere  ');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith({
      text: '  hello\nthere  ',
      media: null,
    });
    await waitFor(() => expect(textarea).toHaveValue(''));
    expect(textarea).toHaveFocus();
  });

  it('sends on Enter with a fine pointer', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const onSend = vi.fn(async () => undefined);

    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={onSend} />);
    const textarea = screen.getByLabelText('Message');

    await user.type(textarea, 'hello{Enter}');

    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith({ text: 'hello', media: null }),
    );
    await waitFor(() => expect(textarea).toHaveValue(''));
  });

  it('inserts a newline on Shift+Enter', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const onSend = vi.fn(async () => undefined);

    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={onSend} />);
    const textarea = screen.getByLabelText('Message');

    await user.type(textarea, 'line one');
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    await user.type(textarea, 'line two');

    expect(onSend).not.toHaveBeenCalled();
    expect(textarea).toHaveValue('line one\nline two');
  });

  it('does not send on Enter with a coarse pointer, but the button sends', async () => {
    setPointer(true);
    const user = userEvent.setup();
    const onSend = vi.fn(async () => undefined);

    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={onSend} />);
    const textarea = screen.getByLabelText('Message');

    await user.type(textarea, 'hello{Enter}');
    expect(onSend).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith({ text: 'hello\n', media: null }),
    );
  });

  it('uses a compact + attach control on a coarse pointer', () => {
    setPointer(true);
    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={vi.fn()} />);

    const attach = screen.getByRole('button', { name: 'Attach media' });
    expect(attach).toHaveTextContent('+');
    expect(attach).toHaveClass('composer-attach-icon');
  });

  it('keeps the Attach label with a fine pointer', () => {
    setPointer(false);
    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={vi.fn()} />);

    const attach = screen.getByRole('button', { name: 'Attach media' });
    expect(attach).toHaveTextContent('Attach');
    expect(attach).not.toHaveClass('composer-attach-icon');
  });

  it('disables Send when the field is empty and no media is attached', () => {
    setPointer(false);
    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('refuses a message over the byte budget', () => {
    setPointer(false);
    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={vi.fn()} />);

    const textarea = screen.getByLabelText('Message');
    fireEvent.change(textarea, {
      target: { value: 'x'.repeat(MAX_MESSAGE_CIPHERTEXT_BYTES) },
    });

    expect(screen.getByText('Message is too long.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('disables the field and the button when the device cannot send', () => {
    setPointer(false);
    render(<Composer gifEnabled={false} gifApiKey="" canSend={false} sending={false} onSend={vi.fn()} />);

    expect(screen.getByLabelText('Message')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Attach media' })).toBeDisabled();
  });

  it('keeps the text and shows an error when a local send fails', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const onSend = vi.fn(async () => {
      throw new Error('storage failed');
    });

    render(<Composer gifEnabled={false} gifApiKey="" canSend sending={false} onSend={onSend} />);
    const textarea = screen.getByLabelText('Message');

    await user.type(textarea, 'keep me');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(
      await screen.findByText("Couldn't queue that message. Try again."),
    ).toBeInTheDocument();
    expect(textarea).toHaveValue('keep me');
  });

  it('shows a quiet notice above the field', () => {
    setPointer(false);
    render(
      <Composer gifEnabled={false} gifApiKey=""
        canSend={false}
        sending={false}
        notice="Unlock this device to send messages."
        onSend={vi.fn()}
      />,
    );

    expect(
      screen.getByText('Unlock this device to send messages.'),
    ).toBeInTheDocument();
  });

  it('previews an image while preparing, then sends it', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const media = makeEnvelopeMedia();
    const pending = deferred<EnvelopeMedia>();
    const prepareMedia = vi.fn(() => pending.promise);
    const onSend = vi.fn(async () => undefined);

    const { container } = render(
      <Composer gifEnabled={false} gifApiKey=""
        canSend
        sending={false}
        onSend={onSend}
        prepareMedia={prepareMedia}
      />,
    );

    const file = new File(['image-bytes'], 'photo.png', { type: 'image/png' });
    pickFile(container, file);

    expect(await screen.findByText('Uploading…')).toBeInTheDocument();
    expect(screen.getByAltText('Attachment preview')).toHaveAttribute(
      'src',
      'blob:preview',
    );
    expect(prepareMedia).toHaveBeenCalledWith(file);
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();

    await act(async () => {
      pending.resolve(media);
    });

    await waitFor(() =>
      expect(screen.queryByText('Uploading…')).not.toBeInTheDocument(),
    );

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeEnabled();
    await user.click(send);

    expect(onSend).toHaveBeenCalledWith({ text: '', media });
    await waitFor(() =>
      expect(
        screen.queryByAltText('Attachment preview'),
      ).not.toBeInTheDocument(),
    );
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  it('sends text and media together', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const media = makeEnvelopeMedia();
    const prepareMedia = vi.fn(async () => media);
    const onSend = vi.fn(async () => undefined);

    const { container } = render(
      <Composer gifEnabled={false} gifApiKey=""
        canSend
        sending={false}
        onSend={onSend}
        prepareMedia={prepareMedia}
      />,
    );

    await user.type(screen.getByLabelText('Message'), 'caption');
    pickFile(
      container,
      new File(['image-bytes'], 'photo.png', { type: 'image/png' }),
    );

    const send = screen.getByRole('button', { name: 'Send' });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);

    expect(onSend).toHaveBeenCalledWith({ text: 'caption', media });
  });

  it('rejects an oversized video without sending', async () => {
    setPointer(false);
    const prepareMedia = vi.fn(async () => {
      throw new MediaProcessingError('video_too_large');
    });
    const onSend = vi.fn(async () => undefined);

    const { container } = render(
      <Composer gifEnabled={false} gifApiKey=""
        canSend
        sending={false}
        onSend={onSend}
        prepareMedia={prepareMedia}
      />,
    );

    pickFile(
      container,
      new File(['video-bytes'], 'clip.mp4', { type: 'video/mp4' }),
    );

    expect(
      await screen.findByText('That video is too large. The limit is 10MB.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it('keeps Retry and Remove after an upload failure and removes it', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const prepareMedia = vi.fn(async () => {
      throw new Error('network down');
    });

    const { container } = render(
      <Composer gifEnabled={false} gifApiKey=""
        canSend
        sending={false}
        onSend={vi.fn()}
        prepareMedia={prepareMedia}
      />,
    );

    pickFile(
      container,
      new File(['image-bytes'], 'photo.png', { type: 'image/png' }),
    );

    expect(
      await screen.findByText("Couldn't upload that file."),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Remove' }));

    await waitFor(() =>
      expect(
        screen.queryByText("Couldn't upload that file."),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('button', { name: 'Retry' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('retries a failed upload with the same file', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const media = makeEnvelopeMedia();
    const prepareMedia = vi
      .fn<() => Promise<EnvelopeMedia>>()
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce(media);

    const { container } = render(
      <Composer gifEnabled={false} gifApiKey=""
        canSend
        sending={false}
        onSend={vi.fn()}
        prepareMedia={prepareMedia}
      />,
    );

    const file = new File(['image-bytes'], 'photo.png', { type: 'image/png' });
    pickFile(container, file);

    await screen.findByText("Couldn't upload that file.");
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled(),
    );
    expect(prepareMedia).toHaveBeenCalledTimes(2);
    expect(prepareMedia).toHaveBeenLastCalledWith(file);
  });

  it('hides the GIF button unless it is enabled and wired', () => {
    const props = {
      canSend: true,
      sending: false,
      onSend: vi.fn(),
      gifApiKey: 'client-key',
      onSendGif: vi.fn(async () => undefined),
    } as const;

    const { rerender } = render(
      <Composer {...props} gifEnabled={false} />,
    );
    expect(
      screen.queryByRole('button', { name: 'Open GIF picker' }),
    ).not.toBeInTheDocument();

    rerender(<Composer {...props} gifEnabled />);
    expect(
      screen.getByRole('button', { name: 'Open GIF picker' }),
    ).toBeInTheDocument();

    rerender(<Composer {...props} gifEnabled gifApiKey="" />);
    expect(
      screen.queryByRole('button', { name: 'Open GIF picker' }),
    ).not.toBeInTheDocument();

    rerender(<Composer {...props} gifEnabled gifApiKey="   " />);
    expect(
      screen.queryByRole('button', { name: 'Open GIF picker' }),
    ).not.toBeInTheDocument();

    rerender(
      <Composer
        canSend
        sending={false}
        onSend={vi.fn()}
        gifEnabled
        gifApiKey="client-key"
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Open GIF picker' }),
    ).not.toBeInTheDocument();
  });

  it('opens the picker and sends exactly one GIF without clearing the draft', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const results: GifSearchResult[] = [
      {
        id: 'hello-hi-662',
        url: 'https://static.klipy.com/ii/example/hello.gif',
        previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
        width: 498,
        height: 320,
        title: 'Hello',
      },
    ];
    const searchGifs = vi.fn(async () => results);
    const onSendGif = vi.fn(async () => undefined);
    const onSend = vi.fn(async () => undefined);

    render(
      <Composer
        canSend
        sending={false}
        onSend={onSend}
        gifEnabled
        gifApiKey="client-key"
        onSendGif={onSendGif}
        searchGifs={searchGifs}
      />,
    );

    await user.type(screen.getByLabelText('Message'), 'draft caption');
    await user.click(screen.getByRole('button', { name: 'Open GIF picker' }));

    const dialog = await screen.findByRole('dialog', { name: 'GIF picker' });
    expect(searchGifs).toHaveBeenCalledWith('', expect.any(AbortSignal));

    await user.click(within(dialog).getByRole('button', { name: 'Hello' }));

    await waitFor(() => expect(onSendGif).toHaveBeenCalledTimes(1));
    expect(onSendGif).toHaveBeenCalledWith(
      makeEnvelopeGif({ width: 498, height: 320 }),
    );
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Message')).toHaveValue('draft caption');
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'GIF picker' }),
      ).not.toBeInTheDocument(),
    );
  });

  it('keeps the picker open and shows an error when sending a GIF fails', async () => {
    setPointer(false);
    const user = userEvent.setup();
    const searchGifs = vi.fn(async () => [
      {
        id: 'hello-hi-662',
        url: 'https://static.klipy.com/ii/example/hello.gif',
        previewUrl: 'https://static.klipy.com/ii/example/hello.webp',
        width: 498,
        height: 320,
        title: 'Hello',
      },
    ]);
    const onSendGif = vi.fn(async () => {
      throw new Error('send failed');
    });

    render(
      <Composer
        canSend
        sending={false}
        onSend={vi.fn()}
        gifEnabled
        gifApiKey="client-key"
        onSendGif={onSendGif}
        searchGifs={searchGifs}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Open GIF picker' }));
    const dialog = await screen.findByRole('dialog', { name: 'GIF picker' });
    await user.click(await within(dialog).findByRole('button', { name: 'Hello' }));

    expect(
      await within(dialog).findByText("Couldn't send that GIF. Try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'GIF picker' })).toBeInTheDocument();
  });
});
