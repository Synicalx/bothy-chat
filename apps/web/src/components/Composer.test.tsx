import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_MESSAGE_CIPHERTEXT_BYTES } from '@bothy/shared/config';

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

afterEach(() => {
  Reflect.deleteProperty(window, 'matchMedia');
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
    expect(onSend).toHaveBeenCalledWith('  hello\nthere  ');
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

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('hello'));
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
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('hello\n'));
  });

  it('disables Send when the field is empty', () => {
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
});
