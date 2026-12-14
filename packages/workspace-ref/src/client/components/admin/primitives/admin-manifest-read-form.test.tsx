// @vitest-environment jsdom
//
// AdminManifestReadForm — no-raw-secrets rule (OR-DASH-009; Claude B turn 04
// Q-A: a secret is shown as a status pill only, and the secret-store
// reference is not displayed either).

import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { AdminManifestReadForm } from './admin-manifest-read-form.js';

afterEach(cleanup);

describe('AdminManifestReadForm — redaction', () => {
  it('redacts a key that is exactly a secret-bearing name', () => {
    render(<AdminManifestReadForm entry={{ id: 'e1', auth: { secretRef: 'file:OPENAI_KEY' } }} />);
    expect(screen.queryByText('file:OPENAI_KEY')).toBeNull();
    expect(screen.getByText(/redacted/)).toBeTruthy();
  });

  it('redacts a key that ends in a secret-bearing name', () => {
    render(
      <AdminManifestReadForm
        entry={{
          id: 'c1',
          configuration: {
            passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
            smtpPassword: 'hunter2',
            clientApiKey: 'sk-live',
          },
        }}
      />
    );
    expect(screen.queryByText('file:POSTGRES_WAREHOUSE_PASSWORD')).toBeNull();
    expect(screen.queryByText('hunter2')).toBeNull();
    expect(screen.queryByText('sk-live')).toBeNull();
    expect(screen.getAllByText(/redacted/)).toHaveLength(3);
  });

  it('does not redact an ordinary field whose name merely contains "token"', () => {
    render(<AdminManifestReadForm entry={{ id: 'm1', maxTokens: 4096, tokenBudget: 'large' }} />);
    expect(screen.getByText('4096')).toBeTruthy();
    expect(screen.getByText('large')).toBeTruthy();
    expect(screen.queryByText(/redacted/)).toBeNull();
  });
});
