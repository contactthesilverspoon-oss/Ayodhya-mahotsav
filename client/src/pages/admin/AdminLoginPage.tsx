import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { clientEnv } from '../../config/env';
import { useStaffAuth } from '../../context/StaffAuthContext';
import { getApiErrorCode, getApiErrorMessage } from '../../lib/api';

export function AdminLoginPage() {
  const { user, loading, login } = useStaffAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) {
      navigate(
        user.role === 'admin' ? '/admin/overview' : '/mediator/codes',
        { replace: true }
      );
    }
  }, [loading, user, navigate]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) {
      return;
    }

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Please enter a valid staff email address.');
      return;
    }
    if (!password) {
      setErrorMessage('Please enter your password.');
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);

    try {
      const signedIn = await login(trimmedEmail, password);
      navigate(
        signedIn.role === 'admin' ? '/admin/overview' : '/mediator/codes',
        { replace: true }
      );
    } catch (err) {
      const code = getApiErrorCode(err);
      if (code === 'ACCOUNT_LOCKED') {
        setErrorMessage(
          'This account is temporarily locked due to repeated failed sign-in attempts. Please wait 15 minutes before retrying.'
        );
      } else {
        setErrorMessage(getApiErrorMessage(err, 'Unable to sign in.'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center bg-[#FAF6EE] px-4 py-12 text-[#1F1A17]">
      <div className="mx-auto w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="inline-flex items-center gap-2.5 text-[#1F1A17]">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#C58B2A]/60 bg-[#1F1A17] font-serif text-lg font-bold text-[#FAF6EE]"
            >
              अ
            </span>
            <span className="font-display text-2xl font-bold tracking-tight">
              {clientEnv.eventName}
            </span>
          </div>
          <p className="mt-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Private Operations &amp; Admin Console
          </p>
        </div>

        <div className="rounded-2xl border border-[#E5D8C0] bg-white p-6 shadow-xs sm:p-8">
          <h1 className="font-display text-3xl font-bold text-[#1F1A17]">
            Staff Sign In
          </h1>
          <p className="mt-1.5 text-sm text-[#5A4F46]">
            Sign in with your seeded administrator or authorized mediator credentials.
          </p>

          {errorMessage ? (
            <div
              role="alert"
              className="mt-5 rounded-lg border border-[#B4431F]/40 bg-red-50/80 px-4 py-3 text-sm text-[#8E3012]"
            >
              {errorMessage}
            </div>
          ) : null}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-5" noValidate>
            <div>
              <label
                htmlFor="staff-email"
                className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
              >
                Email Address
              </label>
              <input
                id="staff-email"
                type="email"
                autoComplete="email"
                required
                disabled={submitting}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@example.com"
                className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] bg-[#FAF6EE]/50 px-3.5 py-2.5 text-sm text-[#1F1A17] focus:border-[#B4431F] focus:bg-white focus:outline-none"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="staff-password"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Password
                </label>
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="text-xs font-medium text-[#B4431F] hover:underline"
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
              <input
                id="staff-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                disabled={submitting}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] bg-[#FAF6EE]/50 px-3.5 py-2.5 text-sm text-[#1F1A17] focus:border-[#B4431F] focus:bg-white focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-lg bg-[#1F1A17] px-4 py-3 text-xs font-semibold uppercase tracking-[0.14em] text-[#FAF6EE] transition-colors hover:bg-[#3A312C] disabled:cursor-not-allowed disabled:opacity-55"
            >
              {submitting ? 'Signing In...' : 'Sign In Securely'}
            </button>
          </form>

          <div className="mt-6 border-t border-[#E5D8C0] pt-4 text-xs text-[#75685D]">
            <p>
              Private administration portal only. Public registration is disabled; all
              sign-ins are protected by CSRF verification, HTTP-only cookies, and audit
              logging.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
