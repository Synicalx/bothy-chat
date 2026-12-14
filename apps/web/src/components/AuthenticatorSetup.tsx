// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import { useEffect, useMemo, useState } from 'react';
import { buildOtpauthUri } from '@bothy/shared/crypto';
import { TOTP_DIGITS } from '@bothy/shared/config';
import QRCode from 'qrcode';

import { TextField } from './Form';

interface AuthenticatorSetupProps {
  /** Server name, used as the authenticator issuer. */
  readonly issuer: string;
  /** The username shown in the authenticator entry. */
  readonly account: string;
  /** Base32 secret generated once when this step begins. */
  readonly secret: string;
  readonly code: string;
  readonly onCodeChange: (code: string) => void;
  readonly disabled?: boolean;
  readonly error?: string | null;
}

interface QrCodeProps {
  readonly value: string;
}

function QrCode({ value }: QrCodeProps) {
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setSvg(null);
    setFailed(false);

    QRCode.toString(value, { type: 'svg', margin: 1 }).then(
      (markup) => {
        if (active) {
          setSvg(markup);
        }
      },
      () => {
        if (active) {
          setFailed(true);
        }
      },
    );

    return () => {
      active = false;
    };
  }, [value]);

  if (failed) {
    return (
      <p className="note">
        The QR code could not be drawn. Enter the secret in your authenticator
        app manually.
      </p>
    );
  }

  if (svg === null) {
    return (
      <p className="qr-placeholder" role="status">
        Drawing the QR code…
      </p>
    );
  }

  return (
    <div
      className="qr-code"
      role="img"
      aria-label="Authenticator setup QR code"
      // The markup is generated locally by the `qrcode` package from the
      // otpauth URI; it contains no user-supplied HTML.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

function formatSecret(secret: string): string {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

/**
 * The shared authenticator step. It never logs the secret: the value is shown
 * once for scanning and is sent to the server only with the account request.
 */
export function AuthenticatorSetup({
  issuer,
  account,
  secret,
  code,
  onCodeChange,
  disabled,
  error,
}: AuthenticatorSetupProps) {
  const uri = useMemo(
    () => buildOtpauthUri({ issuer, account, secret }),
    [issuer, account, secret],
  );

  return (
    <div className="auth-section">
      <h2>Scan this code</h2>
      <p className="note">
        Scan the QR code with an authenticator app, or enter the secret by hand.
      </p>
      <QrCode value={uri} />
      <div className="secret-block">
        <p className="field-label">Secret</p>
        <code className="secret-value">{formatSecret(secret)}</code>
      </div>
      <TextField
        id="totp-code"
        label={`${TOTP_DIGITS}-digit code`}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        maxLength={TOTP_DIGITS}
        value={code}
        onChange={(event) =>
          onCodeChange(event.target.value.replace(/\D/g, '').slice(0, TOTP_DIGITS))
        }
        hint="Enter the current code from your authenticator app."
        error={error}
        disabled={disabled}
        required
      />
    </div>
  );
}
