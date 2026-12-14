// Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.
import type { ReactNode } from 'react';

interface AuthCardProps {
  readonly serverName: string;
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly children?: ReactNode;
  readonly footer?: ReactNode;
}

/** The single auth card shell shared by setup, join, reset, and login. */
export function AuthCard({
  serverName,
  title,
  subtitle,
  children,
  footer,
}: AuthCardProps) {
  return (
    <section className="card auth-card" aria-labelledby="auth-title">
      <p className="product">{serverName}</p>
      <h1 id="auth-title">{title}</h1>
      {subtitle !== undefined && <p className="lead">{subtitle}</p>}
      {children}
      {footer !== undefined && <div className="auth-footer">{footer}</div>}
    </section>
  );
}
