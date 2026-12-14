// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { makeEnvelopeGif } from '../test/chat-context';
import { GifView } from './GifView';

describe('GifView', () => {
  it('renders the full GIF with provider metadata', () => {
    const gif = makeEnvelopeGif({ title: 'Hello', width: 498, height: 320 });

    render(<GifView gif={gif} />);

    const image = screen.getByAltText('Hello');
    expect(image).toHaveAttribute('src', gif.url);
    expect(image).toHaveAttribute('width', '498');
    expect(image).toHaveAttribute('height', '320');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(image).toHaveClass('message-gif');
  });

  it('uses the generic alt text when the GIF has no title', () => {
    render(<GifView gif={makeEnvelopeGif({ title: undefined })} />);
    expect(screen.getByAltText('GIF')).toBeInTheDocument();
  });

  it('refuses a URL that is not a KLIPY media host', () => {
    render(
      <GifView
        gif={makeEnvelopeGif({
          url: 'https://evil.example/full.gif',
          previewUrl: 'https://evil.example/preview.webp',
        })}
      />,
    );

    expect(screen.queryByRole('img', { name: 'Hello' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'GIF unavailable' })).toHaveTextContent(
      'GIF unavailable',
    );
  });

  it('falls back to the preview, then to the unavailable state', () => {
    const gif = makeEnvelopeGif();

    render(<GifView gif={gif} />);

    const image = screen.getByAltText('Hello');
    fireEvent.error(image);

    expect(screen.getByAltText('Hello')).toHaveAttribute('src', gif.previewUrl);

    fireEvent.error(screen.getByAltText('Hello'));

    expect(screen.getByRole('img', { name: 'GIF unavailable' })).toBeInTheDocument();
  });

  it('starts on the preview when the full URL is invalid', () => {
    const gif = makeEnvelopeGif({ url: 'https://evil.example/full.gif' });

    render(<GifView gif={gif} />);

    expect(screen.getByAltText('Hello')).toHaveAttribute('src', gif.previewUrl);
  });
});
