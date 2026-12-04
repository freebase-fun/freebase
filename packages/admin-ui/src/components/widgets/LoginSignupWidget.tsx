import { Button } from '@ds/components/primitives/Button';
import { Card } from '@ds/components/primitives/Card';
import { Icon } from '@ds/components/primitives/Icon';
import { Input } from '@ds/components/primitives/Input';
import { Logo } from '@ds/components/primitives/Logo';
import { Notice } from '@ds/components/primitives/Notice';
import { Text } from '@ds/components/primitives/Text';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import {
  confirmPasswordReset,
  getAuthConfig,
  getOAuthRedirectUrl,
  loginWithMagicLink,
  loginWithOAuthCode,
  loginWithPassword,
  requestMagicLink,
  requestPasswordReset,
} from '../../api/auth';
import { FreebaseApiError } from '../../api/client';
import { queryKeys } from '../../api/query-keys';
import type { LoginResponse } from '../../api/types';
import styles from './LoginSignupWidget.module.css';

export type AuthScreenMode = 'login' | 'signup' | 'reset-confirm';

export interface LoginSignupWidgetProps {
  mode: AuthScreenMode;
  magicToken?: string;
  oauthCode?: string;
  oauthError?: string;
  resetToken?: string;
  onAuthenticated: (session: LoginResponse) => void;
  onSwitchMode: (nextMode: 'login' | 'signup') => void;
}

export function LoginSignupWidget({
  mode,
  magicToken,
  oauthCode,
  oauthError,
  resetToken,
  onAuthenticated,
  onSwitchMode,
}: LoginSignupWidgetProps) {
  const emailId = useId();
  const passwordId = useId();
  const confirmPasswordId = useId();

  const [loginMethod, setLoginMethod] = useState<'password' | 'magic-link' | 'forgot'>(
    'password',
  );
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    oauthError ? `OAuth sign-in failed (${oauthError})` : null,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const redeemedRef = useRef<string | null>(null);

  const authConfigQuery = useQuery({
    queryKey: queryKeys.authConfig,
    queryFn: getAuthConfig,
    staleTime: 60_000,
    retry: false,
  });

  const oauthProviders = authConfigQuery.data?.oauth_providers ?? [];
  const signupEnabled = authConfigQuery.data?.signup_enabled ?? false;
  const emailConfigured = authConfigQuery.data?.email_configured ?? false;

  useEffect(() => {
    if (!emailConfigured && loginMethod !== 'password') {
      setLoginMethod('password');
    }
  }, [emailConfigured, loginMethod]);

  useEffect(() => {
    setError(oauthError ? `OAuth sign-in failed (${oauthError})` : null);
    setNotice(null);
    if (mode !== 'login') {
      setLoginMethod('password');
    }
  }, [mode, oauthError]);

  useEffect(() => {
    const tokenKey = magicToken
      ? `magic:${magicToken}`
      : oauthCode
        ? `oauth:${oauthCode}`
        : null;
    if (!tokenKey || mode !== 'login' || redeemedRef.current === tokenKey) {
      return;
    }
    redeemedRef.current = tokenKey;
    setBusy(true);
    setError(null);

    const run = magicToken
      ? loginWithMagicLink(magicToken)
      : loginWithOAuthCode(oauthCode ?? '');

    void run
      .then((session) => {
        onAuthenticated(session);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Sign-in link expired or invalid');
      })
      .finally(() => {
        setBusy(false);
      });
  }, [magicToken, oauthCode, mode, onAuthenticated]);

  const basePath = import.meta.env.BASE_URL.replace(/\/+$/, '');
  const callbackUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${basePath}/login`
      : undefined;

  const handlePasswordSignIn = async () => {
    if (!email.trim() || !password) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const session = await loginWithPassword(email.trim(), password);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in');
    } finally {
      setBusy(false);
    }
  };

  const handleMagicLinkSend = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      try {
        await requestMagicLink(trimmedEmail, callbackUrl);
      } catch (err) {
        if (
          err instanceof FreebaseApiError &&
          err.status === 400 &&
          err.message.includes('AUTH_REDIRECT_URLS')
        ) {
          await requestMagicLink(trimmedEmail);
        } else {
          throw err;
        }
      }
      setNotice(
        mode === 'signup'
          ? 'Check your email (or server console in dev log mode) for your verification sign-in link.'
          : 'If your account is eligible, a one-time sign-in link is on its way.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send magic link');
    } finally {
      setBusy(false);
    }
  };

  const handleForgotSend = async () => {
    if (!email.trim()) {
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await requestPasswordReset(email.trim());
      setNotice('If that email exists, a password reset link has been queued.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not request password reset');
    } finally {
      setBusy(false);
    }
  };

  const handleResetConfirm = async () => {
    if (!resetToken) {
      setError('Missing password reset token in URL');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await confirmPasswordReset(resetToken, password);
      setPassword('');
      setConfirmPassword('');
      onSwitchMode('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reset password');
    } finally {
      setBusy(false);
    }
  };

  const startOAuth = (provider: 'google' | 'github') => {
    window.location.assign(getOAuthRedirectUrl(provider, callbackUrl));
  };

  if (mode === 'reset-confirm') {
    return (
      <Card>
        <form
          className={styles.form}
          onSubmit={(e) => {
            e.preventDefault();
            void handleResetConfirm();
          }}
        >
          <div className={styles.header}>
            <Text preset="heading-lg">Set a new password</Text>
            <Text preset="body-sm" color="muted">
              Choose an 8+ character password for your account.
            </Text>
          </div>

          {error ? (
            <Notice type="danger" title="Authentication error">
              <Text preset="body-sm">{error}</Text>
            </Notice>
          ) : null}
          {notice ? (
            <Notice type="success" title="Password updated">
              <Text preset="body-sm">{notice}</Text>
            </Notice>
          ) : null}

          <div className={styles.field}>
            <label htmlFor={passwordId}>
              <Text preset="label-base">New password</Text>
            </label>
            <Input
              id={passwordId}
              type="password"
              value={password}
              placeholder="At least 8 characters"
              disabled={busy}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor={confirmPasswordId}>
              <Text preset="label-base">Confirm password</Text>
            </label>
            <Input
              id={confirmPasswordId}
              type="password"
              value={confirmPassword}
              placeholder="Repeat password"
              disabled={busy}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>

          <Button kind="primary" type="submit" disabled={busy || !password}>
            {busy ? 'Saving…' : 'Update password'}
          </Button>

          <button
            type="button"
            className={styles.switchLink}
            onClick={() => onSwitchMode('login')}
          >
            ← Back to sign in
          </button>
        </form>
      </Card>
    );
  }

  const isSignup = mode === 'signup';
  const isForgot = !isSignup && loginMethod === 'forgot';
  const isMagic = isSignup || loginMethod === 'magic-link';

  return (
    <Card>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (isForgot) {
            void handleForgotSend();
          } else if (isMagic) {
            void handleMagicLinkSend();
          } else {
            void handlePasswordSignIn();
          }
        }}
      >
        <div className={styles.header}>
          {isSignup || isForgot ? (
            <>
              <div className={styles.titleRow}>
                <Text preset="heading-lg">
                  {isSignup ? 'Create an account' : 'Reset password'}
                </Text>
              </div>
              <Text preset="body-sm" color="muted">
                {isSignup
                  ? 'Verify your email or continue with OAuth. An admin must grant Admin access before opening this console.'
                  : 'We will queue a single-use reset link for your account.'}
              </Text>
            </>
          ) : (
            <div className={styles.logoSlot}>
              <Logo size="md" variant="monogram" />
              <div className={styles.brandStack}>
                <Logo size="sm" variant="full" />
                <span className={styles.logoSubtitle}>DEV STUDIO</span>
              </div>
            </div>
          )}
        </div>

        {error ? (
          <Notice type="danger" title="Sign-in error">
            <Text preset="body-sm">{error}</Text>
          </Notice>
        ) : null}
        {notice ? (
          <Notice type="info" title="Check your inbox">
            <Text preset="body-sm">{notice}</Text>
          </Notice>
        ) : null}

        {!isSignup && !isForgot && emailConfigured && (
          <div className={styles.segmented} role="tablist" aria-label="Sign-in method">
            <button
              type="button"
              role="tab"
              aria-selected={loginMethod === 'password'}
              className={[
                styles.segmentBtn,
                loginMethod === 'password' && styles.segmentBtnActive,
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => setLoginMethod('password')}
            >
              Password
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={loginMethod === 'magic-link'}
              className={[
                styles.segmentBtn,
                loginMethod === 'magic-link' && styles.segmentBtnActive,
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => setLoginMethod('magic-link')}
            >
              Email link
            </button>
          </div>
        )}

        <div className={styles.field}>
          <label htmlFor={emailId}>
            <Text preset="label-base">Email</Text>
          </label>
          <Input
            id={emailId}
            type="email"
            value={email}
            disabled={busy}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>

        {!isSignup && loginMethod === 'password' && (
          <div className={styles.field}>
            <div className={styles.labelRow}>
              <label htmlFor={passwordId}>
                <Text preset="label-base">Password</Text>
              </label>
              {emailConfigured && (
                <button
                  type="button"
                  className={styles.inlineLink}
                  onClick={() => setLoginMethod('forgot')}
                >
                  Forgot password?
                </button>
              )}
            </div>
            <Input
              id={passwordId}
              type="password"
              value={password}
              disabled={busy}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
        )}

        <Button
          kind="primary"
          type="submit"
          disabled={
            busy ||
            email.trim().length === 0 ||
            (!isSignup && loginMethod === 'password' && password.length === 0)
          }
        >
          {busy
            ? 'Working…'
            : isSignup
              ? 'Email sign-up link'
              : isForgot
                ? 'Send reset link'
                : isMagic
                  ? 'Email sign-in link'
                  : 'Sign in'}
        </Button>

        {isForgot ? (
          <button
            type="button"
            className={styles.switchLink}
            onClick={() => setLoginMethod('password')}
          >
            ← Back to password sign in
          </button>
        ) : (
          <>
            {oauthProviders.length > 0 && (
              <>
                <div className={styles.dividerRow}>
                  <span className={styles.dividerLine} />
                  <span>or continue with</span>
                  <span className={styles.dividerLine} />
                </div>

                <div className={styles.oauthRow}>
                  {oauthProviders.includes('google') && (
                    <Button
                      kind="info"
                      outlined
                      small
                      disabled={busy}
                      onClick={() => startOAuth('google')}
                    >
                      <span className={styles.btnContent}>
                        <Icon name="globe" size={14} />
                        <span>Google</span>
                      </span>
                    </Button>
                  )}
                  {oauthProviders.includes('github') && (
                    <Button
                      kind="info"
                      outlined
                      small
                      disabled={busy}
                      onClick={() => startOAuth('github')}
                    >
                      <span className={styles.btnContent}>
                        <Icon name="git-branch" size={14} />
                        <span>GitHub</span>
                      </span>
                    </Button>
                  )}
                </div>
              </>
            )}

            {(isSignup || signupEnabled) && (
              <p className={styles.footerPrompt}>
                {isSignup ? 'Already have an account?' : "Don't have an account?"}{' '}
                <button
                  type="button"
                  className={styles.inlineLink}
                  onClick={() => onSwitchMode(isSignup ? 'login' : 'signup')}
                >
                  {isSignup ? 'Sign in' : 'Sign up'}
                </button>
              </p>
            )}
          </>
        )}
      </form>
    </Card>
  );
}
