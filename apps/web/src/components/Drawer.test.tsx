// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useRef, useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { Drawer, MenuButton } from './Drawer';

function Harness() {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  return (
    <div>
      <MenuButton buttonRef={buttonRef} expanded={open} onClick={() => setOpen(true)} />
      <button type="button" onClick={() => setOpen(true)}>
        Outside
      </button>
      {open && (
        <Drawer
          title="Menu"
          onClose={() => setOpen(false)}
          returnFocusRef={buttonRef}
        >
          <nav aria-label="Drawer channels">
            <button type="button" onClick={() => setOpen(false)}>
              general
            </button>
          </nav>
        </Drawer>
      )}
    </div>
  );
}

describe('Drawer', () => {
  it('opens as a modal dialog with focus inside', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const menu = screen.getByRole('button', { name: 'Open menu' });
    await user.click(menu);

    const dialog = screen.getByRole('dialog', { name: 'Menu' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('closes on Escape and returns focus to the menu button', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const menu = screen.getByRole('button', { name: 'Open menu' });
    await user.click(menu);
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
    expect(menu).toHaveFocus();
    expect(menu).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes on the close button and returns focus', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const menu = screen.getByRole('button', { name: 'Open menu' });
    await user.click(menu);
    await user.click(screen.getByRole('button', { name: 'Close menu' }));

    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument();
    expect(menu).toHaveFocus();
  });

  it('traps Tab inside the drawer', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Open menu' }));

    const dialog = screen.getByRole('dialog', { name: 'Menu' });
    const close = screen.getByRole('button', { name: 'Close menu' });
    const generalButton = screen.getByRole('button', { name: 'general' });

    close.focus();
    await user.tab({ shift: true });
    expect(generalButton).toHaveFocus();

    await user.tab();
    expect(close).toHaveFocus();

    expect(dialog.contains(document.activeElement)).toBe(true);
  });
});
