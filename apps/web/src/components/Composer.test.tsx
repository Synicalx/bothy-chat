import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvelopeMedia } from '@bothy/shared/envelope';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';

import { MediaProcessingError } from '../media/process';
import { makeEnvelopeMedia } from '../test/chat-context';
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

    render(<Composer canSend sending={false} onSend={onSend} />);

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

    render(<Composer canSend sending={false} onSend={onSend} />);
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

    render(<Composer canSend sending={false} onSend={onSend} />);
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

    render(<Composer canSend sending={false} onSend={onSend} />);
    const textarea = screen.getByLabelText('Message');

    await user.type(textarea, 'hello{Enter}');
    expect(onSend).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(onSend).toHaveBeenCalledWith({ text: 'hello\n', media: null }),
    );
  });

  it('disables Send when the field is empty and no media is attached', () => {
    setPointer(false);
    render(<Composer canSend sending={false} onSend={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('refuses a message over the byte budget', () => {
    setPointer(false);
    render(<Composer canSend sending={false} onSend={vi.fn()} />);

    const textarea = screen.getByLabelText('Message');
    fireEvent.change(textarea, {
      target: { value: 'x'.repeat(MAX_MESSAGE_CIPHERTEXT_BYTES) },
    });

    expect(screen.getByText('Message is too long.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('disables the field and the button when the device cannot send', () => {
    setPointer(false);
    render(<Composer canSend={false} sending={false} onSend={vi.fn()} />);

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

    render(<Composer canSend sending={false} onSend={onSend} />);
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
      <Composer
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
      <Composer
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
      <Composer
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
      <Composer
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
      <Composer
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
      <Composer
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
});
