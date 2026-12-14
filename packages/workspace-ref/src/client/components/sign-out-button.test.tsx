// @vitest-environment jsdom
//
// SignOutButton — AMEND-nexus-admin-people-access-v0-1-0 Law H: a session
// can be ended with a control that says what it does.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { SignOutButton } from './sign-out-button.js';

afterEach(cleanup);

describe('SignOutButton', () => {
  it('is a button that says Sign out and signs out', () => {
    const onSignOut = vi.fn();
    render(<SignOutButton onSignOut={onSignOut} sessionId="abcdef0123456789" />);
    const button = screen.getByRole('button', { name: 'Sign out' });
    fireEvent.click(button);
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('says which session it ends, without the whole id', () => {
    render(<SignOutButton onSignOut={vi.fn()} sessionId="abcdef0123456789" />);
    const title = screen.getByRole('button', { name: 'Sign out' }).getAttribute('title') ?? '';
    expect(title).toContain('abcdef01');
    expect(title).not.toContain('abcdef0123456789');
  });
});
