import axios from 'axios';
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { clientEnv } from '../../config/env';
import { AWARD_CATEGORIES, type AwardCategory } from '../../constants/awards';
import { apiClient, getApiErrorMessage } from '../../lib/api';

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement,
        opts: {
          sitekey: string;
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
    };
  }
}

interface CloudinaryUploadParams {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  allowedFormats: string;
  signature: string;
}

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const TURNSTILE_SCRIPT_ID = 'cf-turnstile-sdk';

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

function loadTurnstileScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.getElementById(
      TURNSTILE_SCRIPT_ID
    ) as HTMLScriptElement | null;
    if (existing) {
      if (window.turnstile || existing.dataset.loaded === 'true') {
        resolve();
      } else {
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener(
          'error',
          () => reject(new Error('Failed to load Turnstile')),
          { once: true }
        );
      }
      return;
    }

    const script = document.createElement('script');
    script.id = TURNSTILE_SCRIPT_ID;
    script.src =
      'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.addEventListener('load', () => {
      script.dataset.loaded = 'true';
      resolve();
    });
    script.addEventListener('error', () => {
      reject(new Error('Failed to load Turnstile'));
    });
    document.head.appendChild(script);
  });
}

export function RegisterPage() {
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

  useEffect(() => {
    return () => {
      if (photoPreviewRef.current) {
        URL.revokeObjectURL(photoPreviewRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (
      submittedRecord ||
      !clientEnv.turnstileSiteKey ||
      !turnstileBoxRef.current
    ) {
      return;
    }

    let cancelled = false;
    loadTurnstileScript()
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
  }, [submittedRecord]);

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
      setPhotoError(
        getApiErrorMessage(
          err,
          'Image upload failed. Please try another JPG, PNG, or WebP photo.'
        )
      );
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
      setSubmitError(getApiErrorMessage(err, 'Unable to complete registration.'));
      if (window.turnstile && turnstileWidgetIdRef.current) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
        setTurnstileToken(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const turnstileRequired = Boolean(clientEnv.turnstileSiteKey);

  return (
    <div className="min-h-screen bg-[#FAF6EE] px-3 py-8 text-[#1F1A17] sm:px-4 sm:py-14">
      <div className="mx-auto w-full max-w-xl">
        <header className="mb-8 text-center">
          <div className="inline-flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#C58B2A]/60 bg-[#1F1A17] font-serif text-lg font-bold text-[#FAF6EE]"
            >
              अ
            </span>
            <span className="font-display text-2xl font-bold text-[#1F1A17] sm:text-3xl">
              {clientEnv.eventName}
            </span>
          </div>
          <p className="mt-2 text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Official Participant Registration
          </p>
        </header>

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
                Once an administrator reviews and approves your entry, your unique
                voting link will be generated and shared with you.
              </p>
            </div>
          </section>
        ) : (
          <section className="rounded-2xl border border-[#E5D8C0] bg-white p-5 shadow-xs sm:p-8">
            <div className="border-b border-[#E5D8C0] pb-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#B4431F]">
                Participant Enrollment
              </p>
              <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
                Submit Your Entry
              </h1>
              <p className="mt-1 text-xs text-[#5A4F46]">
                Complete your details and select one award category. Registrations enter
                administrator review before public voting opens (18 Dec 2026 – 6 Jan
                2027, IST).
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
  );
}
