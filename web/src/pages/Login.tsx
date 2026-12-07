import { useEffect, useState, type FormEvent } from 'react';
import { KeyRound, LogIn, Mail, Pickaxe } from 'lucide-react';
import { api, errorMessage } from '../api';
import { Button } from '../components/ui';
import { useAuth } from '../state/Auth';

export function Login() {
  const { verifyCode } = useAuth();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeRequested, setCodeRequested] = useState(false);
  const [resendAt, setResendAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'send' | 'verify' | null>(null);

  useEffect(() => {
    if (resendAt === null) return;
    const timer = window.setTimeout(() => setResendAt(null), Math.max(0, resendAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [resendAt]);

  const requestCode = async () => {
    setBusy('send');
    setError(null);
    try {
      await api.post('/api/auth/request-code', { email: email.trim() });
      setCodeRequested(true);
      setResendAt(Date.now() + 60_000);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!codeRequested) {
      await requestCode();
      return;
    }
    setBusy('verify');
    setError(null);
    try {
      await verifyCode(code);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(null);
    }
  };

  const changeEmail = () => {
    setCodeRequested(false);
    setCode('');
    setError(null);
  };

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <div className="brand" style={{ justifyContent: 'center', fontSize: 40 }}>
          <span className="brand-mark" style={{ width: 52, height: 52 }}>
            <Pickaxe size={32} strokeWidth={2.6} />
          </span>
          MAICRA
        </div>
        <h1 className="login-title">{codeRequested ? 'Check your email' : 'Welcome back'}</h1>

        {codeRequested ? (
          <>
            <p className="login-help" id="login-code-help">
              If <strong>{email.trim()}</strong> is the admin email, look for an 8-digit code. Check your spam folder if it hasn’t arrived.
            </p>
            <label className="field">
              <span className="field-label">Verification code</span>
              <span className="input-icon">
                <KeyRound size={18} />
                <input
                  className="input input-light"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  aria-describedby="login-code-help"
                  pattern="[0-9]{8}"
                  autoFocus
                  required
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 8))}
                />
              </span>
            </label>
          </>
        ) : (
          <label className="field">
            <span className="field-label">Email</span>
            <span className="input-icon">
              <Mail size={18} />
              <input
                className="input input-light"
                type="email"
                autoComplete="email"
                autoFocus
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
              />
            </span>
          </label>
        )}

        {error ? (
          <div className="form-error" role="alert">
            {error}
          </div>
        ) : null}

        <Button
          type="submit"
          size="lg"
          busy={busy === (codeRequested ? 'verify' : 'send')}
          disabled={busy !== null || (codeRequested ? code.length !== 8 : !email.trim())}
        >
          {codeRequested ? <LogIn size={20} /> : <Mail size={20} />}
          {codeRequested ? 'Sign in' : 'Send sign-in code'}
        </Button>
        {codeRequested ? (
          <div className="login-actions">
            <Button type="button" variant="dark" disabled={busy !== null} onClick={changeEmail}>
              Change email
            </Button>
            <Button
              type="button"
              variant="dark"
              busy={busy === 'send'}
              disabled={busy !== null || resendAt !== null}
              onClick={() => void requestCode()}
            >
              Resend code
            </Button>
          </div>
        ) : null}
      </form>
    </div>
  );
}
