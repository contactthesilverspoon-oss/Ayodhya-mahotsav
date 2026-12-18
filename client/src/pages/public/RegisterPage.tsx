import axios from 'axios';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { clientEnv } from '../../config/env';
import { AWARD_CATEGORIES, type AwardCategory } from '../../constants/awards';
import { apiClient, getApiErrorMessage } from '../../lib/api';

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

export function RegisterPage() {
  // Step 1: Code validation
  const [accessCode, setAccessCode] = useState('');
  const [validatingCode, setValidatingCode] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [verifiedEntry, setVerifiedEntry] = useState<{
    label: string;
    expiresAt: string;
  } | null>(null);

  // Step 2: Registration form
  const [fullName, setFullName] = useState('');
  const [awardCategory, setAwardCategory] = useState<AwardCategory | ''>('');
  const [instagramUrl, setInstagramUrl] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [bio, setBio] = useState('');

  // Photo upload
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const photoPreviewRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (photoPreviewRef.current) {
        URL.revokeObjectURL(photoPreviewRef.current);
      }
    };
  }, []);
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState('');
  const [uploadedPhotoPublicId, setUploadedPhotoPublicId] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);

  // Submit
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedRecord, setSubmittedRecord] = useState<{
    id: string;
    fullName: string;
    awardCategory: string;
    message: string;
  } | null>(null);

  const handleValidateCode = async (e: FormEvent) => {
    e.preventDefault();
    if (validatingCode) return;

    const trimmed = accessCode.trim();
    if (trimmed.length < 8) {
      setCodeError('Please enter your complete mediator-provided registration code.');
      return;
    }

    setValidatingCode(true);
    setCodeError(null);
    try {
      const res = await apiClient.post<{
        ok: boolean;
        valid: boolean;
        label: string;
        expiresAt: string;
      }>('/creators/validate-code', { accessCode: trimmed });

      setVerifiedEntry({
        label: res.data.label,
        expiresAt: res.data.expiresAt,
      });
    } catch (err) {
      setCodeError(
        getApiErrorMessage(err, 'Unable to verify access code. Please check and retry.')
      );
    } finally {
      setValidatingCode(false);
    }
  };

  const handlePhotoSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setPhotoError(null);

    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      setPhotoError('Please choose a JPG, PNG, or WebP image file.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setPhotoError('Profile photograph must be 5 MB or smaller.');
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
      }>('/creators/upload-signature', { accessCode: accessCode.trim() });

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
          'Image upload failed. Please ensure Cloudinary is configured and try again.'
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
        ...(uploadedPhotoPublicId ? { profilePhotoPublicId: uploadedPhotoPublicId } : {}),
        instagramUrl: instagramUrl.trim(),
        email: email.trim(),
        phone: phone.trim(),
        ...(bio.trim() ? { bio: bio.trim() } : {}),
        accessCode: accessCode.trim(),
      });

      setSubmittedRecord({
        id: res.data.registration.id,
        fullName: res.data.registration.fullName,
        awardCategory: res.data.registration.awardCategory,
        message: res.data.registration.message,
      });
    } catch (err) {
      setSubmitError(getApiErrorMessage(err, 'Unable to complete registration.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF6EE] px-4 py-10 text-[#1F1A17] sm:py-14">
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
            Participant Registration Portal
          </p>
        </header>

        {submittedRecord ? (
          <section className="rounded-2xl border border-emerald-300 bg-white p-6 shadow-xs sm:p-8">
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
                Your single-use registration code has now been redeemed. Once an
                administrator approves your entry, your unique voting link will be issued.
              </p>
            </div>
          </section>
        ) : !verifiedEntry ? (
          <section className="rounded-2xl border border-[#E5D8C0] bg-white p-6 shadow-xs sm:p-8">
            <h1 className="font-display text-3xl font-bold text-[#1F1A17]">
              Enter Registration Access Code
            </h1>
            <p className="mt-2 text-sm text-[#4A4039]">
              Enter the single-use access code issued by your event mediator to unlock the
              participant registration form.
            </p>

            {codeError ? (
              <div
                role="alert"
                className="mt-4 rounded-lg border border-[#B4431F]/40 bg-red-50 px-4 py-3 text-sm text-[#8E3012]"
              >
                {codeError}
              </div>
            ) : null}

            <form onSubmit={(e) => void handleValidateCode(e)} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="access-code-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                >
                  Registration Code *
                </label>
                <input
                  id="access-code-input"
                  type="text"
                  required
                  disabled={validatingCode}
                  value={accessCode}
                  onChange={(e) => setAccessCode(e.target.value)}
                  placeholder="AYM-XXXX-XXXX-XXXX-XXXX"
                  className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] bg-[#FAF6EE]/50 px-3.5 py-2.5 font-mono text-sm uppercase tracking-wider focus:border-[#B4431F] focus:bg-white focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={validatingCode}
                className="w-full rounded-lg bg-[#1F1A17] px-4 py-3 text-xs font-semibold uppercase tracking-[0.14em] text-[#FAF6EE] hover:bg-[#3A312C] disabled:opacity-55"
              >
                {validatingCode ? 'Verifying Code...' : 'Verify Access Code'}
              </button>
            </form>
          </section>
        ) : (
          <section className="rounded-2xl border border-[#E5D8C0] bg-white p-6 shadow-xs sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5D8C0] pb-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-emerald-800">
                  Access Code Verified
                </p>
                <h1 className="mt-1 font-display text-3xl font-bold text-[#1F1A17]">
                  Participant Details
                </h1>
              </div>
              <span className="rounded-full border border-[#E5D8C0] bg-[#FAF6EE] px-3 py-1 text-xs font-medium text-[#4A4039]">
                {verifiedEntry.label}
              </span>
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
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                  Full Name *
                </label>
                <input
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
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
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
                  <div className="flex-1">
                    <input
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
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                  Instagram Profile URL *
                </label>
                <input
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
                  <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                    Email Address *
                  </label>
                  <input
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
                  <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                    Phone Number *
                  </label>
                  <input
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
                <label className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]">
                  Short Bio / Introduction (Optional)
                </label>
                <textarea
                  rows={3}
                  maxLength={500}
                  disabled={submitting}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Brief introduction (max 500 characters)"
                  className="mt-1.5 w-full rounded-lg border border-[#E5D8C0] px-3.5 py-2.5 text-sm focus:border-[#B4431F] focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || uploadingPhoto || !uploadedPhotoUrl || !awardCategory}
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
