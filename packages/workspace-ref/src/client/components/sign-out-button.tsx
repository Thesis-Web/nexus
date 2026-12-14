// packages/workspace-ref/src/client/components/sign-out-button.tsx
//
// AMEND-nexus-admin-people-access-v0-1-0 Law H — a session can be ended
// with a control that says what it does. (Before, the only way out was an
// unlabelled letter in the top bar, and it ended nothing on the server.)

interface Props {
  onSignOut: () => void;
  sessionId?: string | null | undefined;
}

export function SignOutButton({ onSignOut, sessionId }: Props) {
  return (
    <button
      type="button"
      className="nx-btn"
      title={sessionId ? `Ends session ${sessionId.slice(0, 8)}…` : 'Ends this session'}
      onClick={onSignOut}
    >
      Sign out
    </button>
  );
}
