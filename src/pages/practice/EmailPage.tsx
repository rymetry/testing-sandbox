import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react';
import { api } from '../../api';
import type { PracticeEmailSendResponse, PracticeEmailVerifyResponse } from '../../types';
import { PageLayout } from '../../ui/PageLayout';

const UNCONFIGURED_NOTICE =
  'Email delivery service is not configured on this server. Start Testing Sandbox locally with EMAIL_API_URL via e2e services.';

function extractError(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const record = data as Record<string, unknown>;
  return typeof record.error === 'string' && record.error.length > 0 ? record.error : null;
}

function isEmailSendSuccess(data: unknown): data is PracticeEmailSendResponse {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return record.sent === true && typeof record.email === 'string' && record.email.length > 0;
}

function isEmailVerifySuccess(data: unknown): data is PracticeEmailVerifyResponse {
  if (typeof data !== 'object' || data === null) return false;
  const record = data as Record<string, unknown>;
  return record.verified === true && typeof record.email === 'string' && record.email.length > 0;
}

export function EmailPage(): JSX.Element {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    void api.practice.email
      .config(controller.signal)
      .catch(() => null)
      .then((result) => {
        if (!result || !mountedRef.current || result.invalidJson) return;
        if (result.status === 200 && result.data && 'configured' in result.data && typeof result.data.configured === 'boolean') {
          setConfigured(result.data.configured);
        }
      });

    return () => {
      mountedRef.current = false;
      controller.abort();
    };
  }, []);

  async function handleSendCode(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setStatus('');
    setSending(true);

    try {
      const response = await api.practice.email.send(email);
      if (!mountedRef.current) return;

      if (response.status === 200 && !response.invalidJson && isEmailSendSuccess(response.data)) {
        setStatus(`Verification code sent to ${response.data.email}`);
        return;
      }

      setError(extractError(response.data) ?? 'Could not send verification code');
    } catch {
      if (!mountedRef.current) return;
      setError('Could not send verification code');
    } finally {
      if (mountedRef.current) {
        setSending(false);
      }
    }
  }

  async function handleVerifyCode(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    setStatus('');
    setVerifying(true);

    try {
      const response = await api.practice.email.verify(email, code);
      if (!mountedRef.current) return;

      if (response.status === 200 && !response.invalidJson && isEmailVerifySuccess(response.data)) {
        setStatus(`Verified ${response.data.email}`);
        setCode('');
        return;
      }

      const fallback = response.status === 400 ? 'Invalid verification code' : 'Could not verify code';
      setError(extractError(response.data) ?? fallback);
    } catch {
      if (!mountedRef.current) return;
      setError('Could not verify code');
    } finally {
      if (mountedRef.current) {
        setVerifying(false);
      }
    }
  }

  return (
    <PageLayout
      title="Email verification"
      intro="バックエンドから外部メール受信サービスへ 6 桁の認証コードを送信し、届いたコードで検証する練習ページです。コードは画面上やレスポンス本文には表示されません。"
      size="narrow"
    >
      {configured === false ? (
        <p className="muted" data-testid="email-service-mode">
          {UNCONFIGURED_NOTICE}
        </p>
      ) : null}

      <form
        aria-labelledby="send-code-title"
        className="card stack stack-wide"
        data-testid="send-code-form"
        noValidate
        onSubmit={(event) => void handleSendCode(event)}
      >
        <h2 id="send-code-title">Send code</h2>
        <div className="field">
          <label htmlFor="verify-email-input">Email</label>
          <input
            id="verify-email-input"
            name="email"
            type="email"
            autoComplete="email"
            data-testid="verify-email-input"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </div>
        <div>
          <button type="submit" className="btn-primary" data-testid="send-code" disabled={sending || verifying}>
            Send verification code
          </button>
        </div>
      </form>

      <form
        aria-labelledby="verify-code-title"
        className="card stack stack-wide"
        data-testid="verify-code-form"
        noValidate
        onSubmit={(event) => void handleVerifyCode(event)}
      >
        <h2 id="verify-code-title">Verify code</h2>
        <div className="field">
          <label htmlFor="verification-code-input">Verification code</label>
          <input
            id="verification-code-input"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            data-testid="verification-code-input"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </div>
        <div>
          <button type="submit" data-testid="verify-code" disabled={sending || verifying}>
            Verify code
          </button>
        </div>
      </form>

      <div data-testid="email-verify-error">
        {error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : null}
      </div>

      <p role="status" className="result" data-testid="email-verify-status">
        {status || null}
      </p>
    </PageLayout>
  );
}
