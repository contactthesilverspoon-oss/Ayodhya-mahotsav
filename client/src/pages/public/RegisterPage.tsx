import axios from 'axios';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { LogoShowcase } from '../../components/public/LogoShowcase';
import { clientEnv } from '../../config/env';
import { AWARD_CATEGORIES, type AwardCategory } from '../../constants/awards';
import { MAIN_EVENT_BRAND } from '../../constants/communityLogos';
import {
  apiClient,
  getApiErrorCode,
  getApiErrorMessage,
} from '../../lib/api';
import {
  GOOGLE_GSI_SCRIPT_ID,
  GOOGLE_GSI_SCRIPT_URL,
  TURNSTILE_SCRIPT_ID,
  TURNSTILE_SCRIPT_URL,
  loadExternalScript,
} from '../../lib/externalScripts';

interface CloudinaryUploadParams {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  allowedFormats: string;
  signature: string;
}

interface VerifiedCodeEntry {
  label: string;
  codeLast4: string;
  expiresAt: string;
}

interface ParticipantAuthSession {
  email: string;
  name: string;
}

interface CreatorSessionResponse {
  ok: boolean;
  codeVerified: boolean;
  authenticated: boolean;
  entry: VerifiedCodeEntry | null;
  participantAuth: ParticipantAuthSession | null;
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const RESET_TO_CODE_ERRORS = new Set([
  'REGISTRATION_CODE_REQUIRED',
  'INVALID_ACCESS_CODE',
  'ACCESS_CODE_EXPIRED',
  'ACCESS_CODE_REVOKED',
  'ACCESS_CODE_REDEEMED',
  'ACCESS_CODE_REASSIGNMENT_BLOCKED',
]);

async function verifyImageBinarySignature(file: File): Promise<boolean> {
  const headerBuffer = await file.slice(0, 12).arrayBuffer();
  const bytes = new Uint8Array(headerBuffer);
  if (bytes.length < 12) {
    return false;
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true;
  }

  // WebP: "RIFF" .... "WEBP"
  const isRiff =
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46;
  const isWebp =
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;
  return isRiff && isWebp;
}

export function RegisterPage() {
  // Onboarding gates: Step 1 (Access Code) -> Step 2 (Participant Google Sign-In) -> Step 3 (Form)
  const [sessionLoading, setSessionLoading] = useState(true);
  const [verifiedEntry, setVerifiedEntry] = useState<VerifiedCodeEntry | null>(null);
  const [participantAuth, setParticipantAuth] =
    useState<ParticipantAuthSession | null>(null);

  const [accessCodeInput, setAccessCodeInput] = useState('');
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);

  const [verifyingGoogle, setVerifyingGoogle] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const googleBtnRef = useRef<HTMLDivElement | null>(null);

  // Registration form fields (Step 3)
  const [fullName, setFullName] = useState('');
  const [awardCategory, setAwardCategory] = useState<AwardCategory | ''>('');
  const [instagramUrl, setInstagramUrl] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');

  // Photo upload
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const photoPreviewRef = useRef<string | null>(null);
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState('');
  const [uploadedPhotoPublicId, setUploadedPhotoPublicId] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  // Bot protection
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileError, setTurnstileError] = useState<string | null>(null);
  const turnstileBoxRef = useRef<HTMLDivElement | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);

  // Submit
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedRecord, setSubmittedRecord] = useState<{
    id: string;
    fullName: string;
    awardCategory: string;
    message: string;
  } | null>(null);

  const syncSession = useCallback(async () => {
    setSessionLoading(true);
    try {
      const res = await apiClient.get<CreatorSessionResponse>('/creators/session');
      if (res.data.codeVerified && res.data.entry) {
        setVerifiedEntry(res.data.entry);
        if (res.data.authenticated && res.data.participantAuth) {
          setParticipantAuth(res.data.participantAuth);
          setFullName((prev) =>
            prev.trim().length > 0 ? prev : res.data.participantAuth!.name
          );
          setEmail((prev) =>
            prev.trim().length > 0 ? prev : res.data.participantAuth!.email
          );
        } else {
          setParticipantAuth(null);
        }
      } else {
        setVerifiedEntry(null);
        setParticipantAuth(null);
      }
    } catch {
      setVerifiedEntry(null);
      setParticipantAuth(null);
    } finally {
      setSessionLoading(false);
    }
  }, []);

  useEffect(() => {
    void syncSession();
    return () => {
      if (photoPreviewRef.current) {
        URL.revokeObjectURL(photoPreviewRef.current);
      }
    };
  }, [syncSession]);

  // Mount Google Identity Services button strictly during Step 2 (after code verification, before auth).
  useEffect(() => {
    if (
      sessionLoading ||
      submittedRecord ||
      !verifiedEntry ||
      participantAuth ||
      !clientEnv.googleClientId ||
      !googleBtnRef.current
    ) {
      return;
    }

    let cancelled = false;
    loadExternalScript(GOOGLE_GSI_SCRIPT_URL, GOOGLE_GSI_SCRIPT_ID)
      .then(() => {
        if (cancelled || !window.google || !googleBtnRef.current) return;
        window.google.accounts.id.initialize({
          client_id: clientEnv.googleClientId,
          callback: async (resp) => {
            if (!resp.credential) return;
            setVerifyingGoogle(true);
            setAuthError(null);
            try {
              const authRes = await apiClient.post<{
                ok: boolean;
                participantAuth: ParticipantAuthSession;
                entry: VerifiedCodeEntry;
              }>('/creators/auth/google', { idToken: resp.credential });

              setVerifiedEntry(authRes.data.entry);
              setParticipantAuth(authRes.data.participantAuth);
              setFullName((prev) =>
                prev.trim().length > 0
                  ? prev
                  : authRes.data.participantAuth.name
              );
              setEmail((prev) =>
                prev.trim().length > 0
                  ? prev
                  : authRes.data.participantAuth.email
              );
            } catch (err) {
              const errCode = getApiErrorCode(err);
              const msg = getApiErrorMessage(
                err,
                'Google sign-in verification failed. Please retry.'
              );
              if (errCode && RESET_TO_CODE_ERRORS.has(errCode)) {
                setVerifiedEntry(null);
                setParticipantAuth(null);
                setCodeError(msg);
              } else {
                setAuthError(msg);
              }
            } finally {
              setVerifyingGoogle(false);
            }
          },
        });
        googleBtnRef.current.innerHTML = '';
        window.google.accounts.id.renderButton(googleBtnRef.current, {
          theme: 'outline',
          size: 'large',
          width: 280,
          text: 'continue_with',
        });
      })
      .catch(() => {
        if (!cancelled) {
          setAuthError('Unable to load Google Sign-In widget.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sessionLoading, submittedRecord, verifiedEntry, participantAuth]);

  // Mount Cloudflare Turnstile widget strictly during Step 3 (verified & authenticated form).
  useEffect(() => {
    if (
      sessionLoading ||
      submittedRecord ||
      !verifiedEntry ||
      !participantAuth ||
      !clientEnv.turnstileSiteKey ||
      !turnstileBoxRef.current
    ) {
      return;
    }

    let cancelled = false;
    loadExternalScript(TURNSTILE_SCRIPT_URL, TURNSTILE_SCRIPT_ID)
      .then(() => {
        if (cancelled || !window.turnstile || !turnstileBoxRef.current) return;
        turnstileBoxRef.current.innerHTML = '';
        turnstileWidgetIdRef.current = window.turnstile.render(
          turnstileBoxRef.current,
          {
            sitekey: clientEnv.turnstileSiteKey,
            callback: (tok) => {
              setTurnstileToken(tok);
              setTurnstileError(null);
            },
            'expired-callback': () => setTurnstileToken(null),
            'error-callback': () => {
              setTurnstileToken(null);
              setTurnstileError(
                'Security verification failed. Please reload the check.'
              );
            },
          }
        );
      })
      .catch(() => {
        if (!cancelled) {
          setTurnstileError('Unable to load Cloudflare Turnstile check.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sessionLoading, submittedRecord, verifiedEntry, participantAuth]);

  const handleValidateCode = async (e: FormEvent) => {
    e.preventDefault();
    if (verifyingCode) return;

    const trimmed = accessCodeInput.trim();
    if (trimmed.length < 8) {
      setCodeError('Please enter the full single-use access code.');
      return;
    }

    setVerifyingCode(true);
    setCodeError(null);
    setAuthError(null);
    setSubmitError(null);

    try {
      const res = await apiClient.post<{
        ok: boolean;
        valid: boolean;
        label: string;
        codeLast4: string;
        expiresAt: string;
      }>('/creators/validate-code', {
        accessCode: trimmed,
      });

      setVerifiedEntry({
        label: res.data.label,
        codeLast4: res.data.codeLast4,
        expiresAt: res.data.expiresAt,
      });
      setParticipantAuth(null);
      setAccessCodeInput('');
    } catch (err) {
      setVerifiedEntry(null);
      setParticipantAuth(null);
      setCodeError(
        getApiErrorMessage(err, 'Invalid or unavailable registration access code.')
      );
    } finally {
      setVerifyingCode(false);
    }
  };

  const handleResetSession = async (scope: 'auth' | 'all') => {
    setCodeError(null);
    setAuthError(null);
    setSubmitError(null);
    setTurnstileToken(null);

    try {
      await apiClient.post('/creators/logout', { scope });
    } catch {
      // Safe fallback to clearing client UI state even if network call fails
    }

    setParticipantAuth(null);
    if (scope === 'all') {
      setVerifiedEntry(null);
    }
  };

  const recoverFromSessionError = async (err: unknown) => {
    const errCode = getApiErrorCode(err);
    const msg = getApiErrorMessage(err, 'Unable to complete registration.');

    if (errCode && RESET_TO_CODE_ERRORS.has(errCode)) {
      setVerifiedEntry(null);
      setParticipantAuth(null);
      setCodeError(msg);
      return true;
    }
    if (errCode === 'REGISTRATION_AUTH_REQUIRED') {
      setParticipantAuth(null);
      setAuthError(msg);
      return true;
    }
    return false;
  };

  const handlePhotoSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;

    setPhotoError(null);

    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      inputEl.value = '';
      setPhotoError('Please choose a valid JPG, PNG, or WebP image file.');
      return;
    }
    if (file.size === 0 || file.size > MAX_FILE_BYTES) {
      inputEl.value = '';
      setPhotoError('Profile photograph must be between 1 KB and 5 MB.');
      return;
    }

    const validSignature = await verifyImageBinarySignature(file).catch(
      () => false
    );
    if (!validSignature) {
      inputEl.value = '';
      setPhotoError(
        'Invalid image file signature. Only genuine JPG, PNG, or WebP photographs are accepted.'
      );
      return;
    }

    if (photoPreviewRef.current) {
      URL.revokeObjectURL(photoPreviewRef.current);
    }
    const localPreview = URL.createObjectURL(file);
    photoPreviewRef.current = localPreview;
    setPhotoPreviewUrl(localPreview);
    setUploadingPhoto(true);
    setUploadedPhotoUrl('');
    setUploadedPhotoPublicId('');

    try {
      const sigRes = await apiClient.post<{
        ok: boolean;
        upload: CloudinaryUploadParams;
      }>('/creators/upload-signature', {});

      const { cloudName, apiKey, timestamp, folder, allowedFormats, signature } =
        sigRes.data.upload;

      const formData = new FormData();
      formData.append('file', file);
      formData.append('api_key', apiKey);
      formData.append('timestamp', String(timestamp));
      formData.append('folder', folder);
      if (allowedFormats) {
        formData.append('allowed_formats', allowedFormats);
      }
      formData.append('signature', signature);

      const uploadRes = await axios.post<{
        secure_url: string;
        public_id: string;
      }>(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, formData, {
        timeout: 30_000,
      });

      setUploadedPhotoUrl(uploadRes.data.secure_url);
      setUploadedPhotoPublicId(uploadRes.data.public_id);
    } catch (err) {
      setUploadedPhotoUrl('');
      setUploadedPhotoPublicId('');
      if (!(await recoverFromSessionError(err))) {
        setPhotoError(
          getApiErrorMessage(
            err,
            'Image upload failed. Please try another JPG, PNG, or WebP photo.'
          )
        );
      }
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSubmitRegistration = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || uploadingPhoto) return;

    if (fullName.trim().length < 2) {
      setSubmitError('Please enter your full name.');
      return;
    }
    if (!awardCategory) {
      setSubmitError('Please choose your award category before submitting.');
      return;
    }
    if (!uploadedPhotoUrl) {
      setSubmitError('Please upload a profile photograph before submitting.');
      return;
    }
    let validInstagram = false;
    try {
      const parsedIg = new URL(instagramUrl.trim());
      const host = parsedIg.hostname.toLowerCase();
      validInstagram =
        parsedIg.protocol === 'https:' &&
        (host === 'instagram.com' ||
          host === 'www.instagram.com' ||
          host === 'instagr.am') &&
        parsedIg.pathname.replace(/\/+$/, '').length > 0;
    } catch {
      validInstagram = false;
    }
    if (!validInstagram) {
      setSubmitError(
        'Instagram URL must be a valid https://www.instagram.com/<handle> profile link.'
      );
      return;
    }
    if (!email.trim().includes('@')) {
      setSubmitError('Please enter a valid email address.');
      return;
    }
    if (phone.replace(/\D/g, '').length < 10) {
      setSubmitError('Please enter a valid phone number with at least 10 digits.');
      return;
    }
    if (clientEnv.turnstileSiteKey && !turnstileToken) {
      setSubmitError('Please complete the security check before submitting.');
      return;
    }

    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        registration: {
          id: string;
          fullName: string;
          awardCategory: string;
          approvalStatus: string;
          message: string;
        };
      }>('/creators/register', {
        fullName: fullName.trim(),
        awardCategory,
        profilePhotoUrl: uploadedPhotoUrl,
        ...(uploadedPhotoPublicId
          ? { profilePhotoPublicId: uploadedPhotoPublicId }
          : {}),
        instagramUrl: instagramUrl.trim(),
        email: email.trim(),
        phone: phone.trim(),
        ...(bio.trim() ? { bio: bio.trim() } : {}),
        ...(turnstileToken ? { turnstileToken } : {}),
      });

      setSubmittedRecord({
        id: res.data.registration.id,
        fullName: res.data.registration.fullName,
        awardCategory: res.data.registration.awardCategory,
        message: res.data.registration.message,
      });
    } catch (err) {
      if (!(await recoverFromSessionError(err))) {
        setSubmitError(getApiErrorMessage(err, 'Unable to complete registration.'));
        if (window.turnstile && turnstileWidgetIdRef.current) {
          window.turnstile.reset(turnstileWidgetIdRef.current);
          setTurnstileToken(null);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    document.title = `${MAIN_EVENT_BRAND.name} — Participant Registration`;
  }, []);

  const turnstileRequired = Boolean(clientEnv.turnstileSiteKey);
  const currentStep = submittedRecord
    ? 4
    : verifiedEntry && participantAuth
      ? 3
      : verifiedEntry
        ? 2
        : 1;

  return (
    <div className="min-h-screen bg-[#FAF6EE] px-3 py-8 text-[#1F1A17] sm:px-4 sm:py-14">
      <div className="mx-auto w-full max-w-4xl">
        <header className="mx-auto mb-6 max-w-xl text-center">
          <div className="inline-flex items-center justify-center gap-3">
            <img
              src={MAIN_EVENT_BRAND.logoSrc}
              alt={MAIN_EVENT_BRAND.name}
              width={MAIN_EVENT_BRAND.width}
              height={MAIN_EVENT_BRAND.height}
              loading="eager"
              decoding="async"
              className="h-14 w-14 shrink-0 object-contain sm:h-16 sm:w-16"
            />
            <span className="font-display text-2xl font-bold tracking-tight text-[#1F1A17] sm:text-3xl">
              {MAIN_EVENT_BRAND.name}
            </span>
          </div>
          <p className="mt-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Participant Onboarding Portal
          </p>

          {!submittedRecord ? (
            <nav
              aria-label="Registration steps"
              className="mt-5 grid grid-cols-3 gap-2 text-left text-[11px]"
            >
              {[
                { step: 1, title: '1. Access Code' },
                { step: 2, title: '2. Sign In' },
                { step: 3, title: '3. Submit Entry' },
              ].map((item) => {
                const done = currentStep > item.step;
                const active = currentStep === item.step;
                return (
                  <div
                    key={item.step}
                    className={`rounded-lg border px-2.5 py-2 font-semibold ${
                      active
                        ? 'border-[#B4431F] bg-white text-[#B4431F]'
                        : done
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                          : 'border-[#E5D8C0] bg-[#F3ECDE]/60 text-[#75685D]'
                    }`}
                  >
                    {done ? '✓ ' : ''}
                    {item.title}
                  </div>
                );
              })}
            </nav>
          ) : null}
        </header>

        <LogoShowcase />

        <div className="mx-auto w-full max-w-xl">
        {submittedRecord ? (
          <section className="rounded-2xl border border-emerald-300 bg-white p-5 shadow-xs sm:p-8">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-emerald-800">
              Submission Received · Pending Approval
            </p>
            <h1 className="mt-2 font-display text-3xl font-bold text-[#1F1A17]">
              Thank You, {submittedRecord.fullName}
            </h1>
            <p className="mt-3 text-sm leading-relaxed text-[#4A4039]">
              {submittedRecord.message}
            </p>
            <div className="mt-6 rounded-xl border border-[#E5D8C0] bg-[#FAF6EE] p-4 text-xs text-[#5A4F46]">
              {uploadedPhotoUrl ? (
                <div className="mb-3 flex items-center gap-3">
                  <img
                    src={uploadedPhotoUrl}
                    alt={submittedRecord.fullName}
                    className="h-14 w-14 rounded-full border border-[#E5D8C0] object-cover"
                  />
                  <div>
                    <p className="font-semibold text-[#1F1A17]">
                      {submittedRecord.fullName}
                    </p>
                    <p className="text-[#5A4F46]">
                      {submittedRecord.awardCategory}
                    </p>
                  </div>
                </div>
              ) : null}
              <p>
                Registration ID:{' '}
                <span className="font-mono font-semibold text-[#1F1A17]">
                  {submittedRecord.id}
                </span>
              </p>
              <p className="mt-1">
                Award Category:{' '}
                <span className="font-semibold text-[#1F1A17]">
                  {submittedRecord.awardCategory}
                </span>
              </p>
              <p className="mt-1">
                Status:{' '}
                <span className="font-semibold text-[#8E3012]">
                  Pending Administrator Approval
                </span>
              </p>
              <p className="mt-2">
                Your single-use registration access code has been redeemed. Once an
                administrator approves your entry, your unique voting link will be
                activated.
              </p>
            </div>
          </section>
        ) : sessionLoading ? (
          <section className="rounded-2xl border border-[#E5D8C0] bg-white p-6 text-center shadow-xs sm:p-8">
            <p className="text-sm text-[#5A4F46]">Checking registration session...</p>
          </section>
        ) : !verifiedEntry ? (
          /* STEP 1: Verify single-use registration access code */
          <section className="rounded-2xl border border-[#E5D8C0] bg-white p-5 shadow-xs sm:p-8">
            <div className="border-b border-[#E5D8C0] pb-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#B4431F]">
                Step 1 of 3 · Invitation Verification
              </p>
              <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
                Enter Access Code
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-[#5A4F46]">
                Enter the single-use registration code issued by the Ayodhya
                Mahotsav administration desk to unlock participant sign-in.
              </p>
            </div>

            {codeError ? (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-[#B4431F]/40 bg-red-50 px-4 py-3 text-sm text-[#8E3012]"
              >
                {codeError}
              </div>
            ) : null}

            <form
              onSubmit={(e) => void handleValidateCode(e)}
              className="mt-6 space-y-4"
              noValidate
            >
              <div>
                <label
                  htmlFor="access-code-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Registration Access Code *
                </label>
                <input
                  id="access-code-input"
                  type="text"
                  required
                  autoComplete="off"
                  disabled={verifyingCode}
                  value={accessCodeInput}
                  onChange={(e) => setAccessCodeInput(e.target.value)}
                  placeholder="AYM-XXXX-XXXX-XXXX-XXXX"
                  className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider focus:border-[#B4431F] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={verifyingCode}
                className="w-full rounded-lg bg-[#B4431F] px-4 py-3 text-xs font-semibold uppercase tracking-[0.14em] text-[#FAF6EE] hover:bg-[#8E3012] disabled:opacity-50"
              >
                {verifyingCode ? 'Verifying Access Code...' : 'Verify Access Code'}
              </button>
            </form>
          </section>
        ) : !participantAuth ? (
          /* STEP 2: Participant login after access code verification */
          <section className="rounded-2xl border border-[#E5D8C0] bg-white p-5 shadow-xs sm:p-8">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">
                    Access Code Verified · Entry: {verifiedEntry.label}
                  </p>
                  <p className="mt-0.5 text-emerald-800">
                    Code ending in ••••-{verifiedEntry.codeLast4}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleResetSession('all')}
                  className="font-semibold text-[#8E3012] underline"
                >
                  Use another code
                </button>
              </div>
            </div>

            <div className="mt-5 border-b border-[#E5D8C0] pb-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#B4431F]">
                Step 2 of 3 · Participant Authentication
              </p>
              <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
                Sign In to Continue
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-[#5A4F46]">
                Authenticate your participant session with Google to unlock and
                bind your registration form to this verified access code.
              </p>
            </div>

            {authError ? (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-[#B4431F]/40 bg-red-50 px-4 py-3 text-sm text-[#8E3012]"
              >
                {authError}
              </div>
            ) : null}

            <div className="mt-6 flex flex-col items-center justify-center rounded-xl border border-[#E5D8C0] bg-[#FAF6EE] p-5 text-center">
              {clientEnv.googleClientId ? (
                <>
                  <div
                    ref={googleBtnRef}
                    className="flex min-h-[44px] items-center justify-center"
                  />
                  {verifyingGoogle ? (
                    <p className="mt-3 text-xs text-[#5A4F46]">
                      Verifying your Google account...
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="text-xs text-[#8E3012]">
                  Google Sign-In is not configured for this registration portal.
                </p>
              )}
            </div>
          </section>
        ) : (
          /* STEP 3: Registration Form (Verified Code + Authenticated Participant) */
          <section className="rounded-2xl border border-[#E5D8C0] bg-white p-5 shadow-xs sm:p-8">
            <div className="mb-5 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="font-semibold">Verified Code:</strong>{' '}
                  ••••-{verifiedEntry.codeLast4} ({verifiedEntry.label})
                </span>
                <button
                  type="button"
                  onClick={() => void handleResetSession('all')}
                  className="font-semibold text-[#8E3012] underline"
                >
                  Change code
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-emerald-200/70 pt-2">
                <span>
                  <strong className="font-semibold">Signed In As:</strong>{' '}
                  {participantAuth.name} ({participantAuth.email})
                </span>
                <button
                  type="button"
                  onClick={() => void handleResetSession('auth')}
                  className="font-semibold text-[#8E3012] underline"
                >
                  Switch Google account
                </button>
              </div>
            </div>

            <div className="border-b border-[#E5D8C0] pb-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#B4431F]">
                Step 3 of 3 · Participant Enrollment
              </p>
              <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
                Submit Your Entry
              </h1>
              <p className="mt-1 text-xs text-[#5A4F46]">
                Complete your details and select one award category. Registrations
                enter administrator review before public voting opens (18 Dec 2026
                – 6 Jan 2027, IST).
              </p>
            </div>

            {submitError ? (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-[#B4431F]/40 bg-red-50 px-4 py-3 text-sm text-[#8E3012]"
              >
                {submitError}
              </div>
            ) : null}

            <form
              onSubmit={(e) => void handleSubmitRegistration(e)}
              className="mt-6 space-y-5"
              noValidate
            >
              <div>
                <label
                  htmlFor="participant-full-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Full Name *
                </label>
                <input
                  id="participant-full-name"
                  type="text"
                  required
                  disabled={submitting}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your full name"
                  className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] px-3.5 py-2.5 text-sm focus:border-[#B4431F] focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="award-category-select"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Choose Your Award Category *
                </label>
                <select
                  id="award-category-select"
                  required
                  disabled={submitting}
                  value={awardCategory}
                  onChange={(e) =>
                    setAwardCategory(e.target.value as AwardCategory | '')
                  }
                  className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2.5 text-sm focus:border-[#B4431F] focus:outline-none"
                >
                  <option value="">-- Select Award Category --</option>
                  {AWARD_CATEGORIES.map((category) => (
                    <option key={category} value={category}>
                      {category}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="profile-photo-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Profile Photograph * (JPG, PNG, WebP · max 5 MB)
                </label>
                <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-center">
                  {photoPreviewUrl ? (
                    <img
                      src={photoPreviewUrl}
                      alt="Profile preview"
                      className="h-20 w-20 shrink-0 rounded-full border border-[#E5D8C0] object-cover"
                    />
                  ) : null}
                  <div className="min-w-0 flex-1">
                    <input
                      id="profile-photo-input"
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={uploadingPhoto || submitting}
                      onChange={(e) => void handlePhotoSelect(e)}
                      className="block w-full text-xs text-[#4A4039] file:mr-3 file:rounded-md file:border file:border-[#E5D8C0] file:bg-[#F3ECDE] file:px-3 py-1.5 file:text-xs file:font-semibold file:text-[#1F1A17]"
                    />
                    {uploadingPhoto ? (
                      <p className="mt-1.5 text-xs text-[#75685D]">
                        Uploading securely to Cloudinary...
                      </p>
                    ) : uploadedPhotoUrl ? (
                      <p className="mt-1.5 text-xs font-medium text-emerald-800">
                        Photograph uploaded cleanly.
                      </p>
                    ) : null}
                    {photoError ? (
                      <p className="mt-1.5 text-xs text-[#8E3012]">{photoError}</p>
                    ) : null}
                  </div>
                </div>
              </div>

              <div>
                <label
                  htmlFor="instagram-url-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Instagram Profile URL *
                </label>
                <input
                  id="instagram-url-input"
                  type="url"
                  required
                  disabled={submitting}
                  value={instagramUrl}
                  onChange={(e) => setInstagramUrl(e.target.value)}
                  placeholder="https://www.instagram.com/your_handle"
                  className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] px-3.5 py-2.5 text-sm focus:border-[#B4431F] focus:outline-none"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="participant-email-input"
                    className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                  >
                    Email Address *
                  </label>
                  <input
                    id="participant-email-input"
                    type="email"
                    required
                    disabled={submitting}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] px-3.5 py-2.5 text-sm focus:border-[#B4431F] focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="participant-phone-input"
                    className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                  >
                    Phone Number *
                  </label>
                  <input
                    id="participant-phone-input"
                    type="tel"
                    required
                    disabled={submitting}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+91 98765 43210"
                    className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] px-3.5 py-2.5 text-sm focus:border-[#B4431F] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="participant-bio-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Short Bio / Introduction (Optional)
                </label>
                <textarea
                  id="participant-bio-input"
                  rows={3}
                  maxLength={500}
                  disabled={submitting}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Brief introduction (max 500 characters)"
                  className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] px-3.5 py-2.5 text-sm focus:border-[#B4431F] focus:outline-none"
                />
              </div>

              {turnstileRequired ? (
                <div className="flex flex-col items-center gap-2 overflow-hidden">
                  <div ref={turnstileBoxRef} className="max-w-full" />
                  {turnstileError ? (
                    <p className="text-xs text-[#8E3012]">{turnstileError}</p>
                  ) : null}
                </div>
              ) : null}

              <button
                type="submit"
                disabled={
                  submitting ||
                  uploadingPhoto ||
                  !uploadedPhotoUrl ||
                  !awardCategory ||
                  (turnstileRequired && !turnstileToken)
                }
                className="w-full rounded-lg bg-[#B4431F] px-4 py-3 text-xs font-semibold uppercase tracking-[0.14em] text-[#FAF6EE] hover:bg-[#8E3012] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? 'Submitting Registration...' : 'Submit Registration'}
              </button>
            </form>
          </section>
        )}
        </div>
      </div>
    </div>
  );
}
