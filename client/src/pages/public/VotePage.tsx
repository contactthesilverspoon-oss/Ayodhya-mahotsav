import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { LogoShowcase } from '../../components/public/LogoShowcase';
import { clientEnv } from '../../config/env';
import { MAIN_EVENT_BRAND } from '../../constants/communityLogos';
import {
  apiClient,
  formatIstDateTime,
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
import {
  validateVoterInfoForm,
  type VoterInfoFieldName,
} from '../../lib/voterValidation';

interface PublicParticipant {
  slug: string;
  fullName: string;
  awardCategory?: string;
  profilePhotoUrl: string;
  instagramUrl: string;
  bio: string | null;
}

interface PublicEventState {
  eventName: string;
  votingStatus: 'scheduled' | 'active' | 'paused' | 'closed';
  startAt: string;
  endAt: string;
  timezone: string;
  pauseReason: string | null;
}

interface SavedVoterProfile {
  fullName: string;
  verifiedEmail: string;
  age: number;
  residentialAddress: string;
  phone: string;
  submittedAt: string;
}

interface VoterSession {
  name: string;
  email: string;
  hasVoted: boolean;
  votedAt: string | null;
  voteReviewStatus?: 'approved' | 'pending_review' | 'rejected' | null;
  hasProfile?: boolean;
  profile?: SavedVoterProfile | null;
}

interface VoterGeoPrecheck {
  votingAllowed: boolean;
  code:
    | 'OK'
    | 'VOTING_COUNTRY_NOT_ALLOWED'
    | 'VOTING_ANONYMIZER_NOT_ALLOWED'
    | 'VOTING_LOCATION_UNVERIFIED';
  message: string;
}

function collectCoarseClientSignals() {
  const width = window.innerWidth;
  const screenBucket =
    width < 640 ? 'mobile' : width < 1024 ? 'tablet' : 'desktop';
  return {
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone?.slice(0, 64),
    language: navigator.language?.slice(0, 32),
    platform: navigator.platform?.slice(0, 48),
    screenBucket,
  };
}

export function VotePage() {
  const { slug } = useParams<{ slug: string }>();

  const [participant, setParticipant] = useState<PublicParticipant | null>(null);
  const [eventState, setEventState] = useState<PublicEventState | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [voter, setVoter] = useState<VoterSession | null>(null);
  const [geoStatus, setGeoStatus] = useState<VoterGeoPrecheck | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [verifyingGoogle, setVerifyingGoogle] = useState(false);

  const [fullNameInput, setFullNameInput] = useState('');
  const [ageInput, setAgeInput] = useState('');
  const [addressInput, setAddressInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [touchedFields, setTouchedFields] = useState<
    Partial<Record<VoterInfoFieldName, boolean>>
  >({});
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileError, setTurnstileError] = useState<string | null>(null);
  const turnstileWidgetIdRef = useRef<string | null>(null);
  const turnstileBoxRef = useRef<HTMLDivElement | null>(null);
  const googleBtnRef = useRef<HTMLDivElement | null>(null);

  const [submittingVote, setSubmittingVote] = useState(false);
  const [voteError, setVoteError] = useState<string | null>(null);
  const [voteSuccess, setVoteSuccess] = useState<{
    voteId: string;
    influencerName: string;
    votedAt: string;
    reviewStatus?: 'approved' | 'pending_review' | 'rejected';
    message?: string;
  } | null>(null);

  const loadInitialData = useCallback(async () => {
    if (!slug) {
      setProfileError('Invalid voting link.');
      setLoadingProfile(false);
      return;
    }

    setLoadingProfile(true);
    setProfileError(null);
    try {
      const [profileRes, voterRes, deviceContextRes] = await Promise.all([
        apiClient.get<{
          ok: boolean;
          influencer: PublicParticipant;
          event: PublicEventState;
        }>(`/public/influencers/${encodeURIComponent(slug)}`),
        apiClient.get<{ ok: boolean; voter: VoterSession }>('/auth/voter/me', {
          validateStatus: (s) => s === 200 || s === 401,
        }),
        apiClient
          .get<{ ok: boolean; geo?: VoterGeoPrecheck }>('/voter/device-context')
          .catch(() => null),
      ]);

      setParticipant(profileRes.data.influencer);
      setEventState(profileRes.data.event);
      setGeoStatus(deviceContextRes?.data?.geo ?? null);
      if (voterRes.status === 200 && voterRes.data.voter) {
        const loadedVoter = voterRes.data.voter;
        setVoter(loadedVoter);
        if (loadedVoter.profile) {
          setFullNameInput(loadedVoter.profile.fullName);
          setAgeInput(String(loadedVoter.profile.age));
          setAddressInput(loadedVoter.profile.residentialAddress);
          setPhoneInput(loadedVoter.profile.phone);
        } else {
          setFullNameInput((prev) => prev || loadedVoter.name);
        }
      } else {
        setVoter(null);
      }
    } catch (err) {
      setParticipant(null);
      setProfileError(
        getApiErrorMessage(err, 'This voting profile could not be found.')
      );
    } finally {
      setLoadingProfile(false);
    }
  }, [slug]);

  useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    document.title = participant
      ? `${participant.fullName} — ${MAIN_EVENT_BRAND.name}`
      : `${MAIN_EVENT_BRAND.name} — Official Vote`;
  }, [participant]);

  // Mount Google Identity Services button when signed out & voting is active.
  useEffect(() => {
    if (
      !participant ||
      eventState?.votingStatus !== 'active' ||
      (geoStatus && !geoStatus.votingAllowed) ||
      voter ||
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
              const verifyRes = await apiClient.post<{
                ok: boolean;
                voter: VoterSession;
              }>('/auth/google/verify', { idToken: resp.credential });
              const signedInVoter = verifyRes.data.voter;
              setVoter(signedInVoter);
              setTouchedFields({});
              setSubmitAttempted(false);
              setVoteError(null);
              if (signedInVoter.profile) {
                setFullNameInput(signedInVoter.profile.fullName);
                setAgeInput(String(signedInVoter.profile.age));
                setAddressInput(signedInVoter.profile.residentialAddress);
                setPhoneInput(signedInVoter.profile.phone);
              } else {
                setFullNameInput(signedInVoter.name);
                setAgeInput('');
                setAddressInput('');
                setPhoneInput('');
              }
            } catch (err) {
              setAuthError(getApiErrorMessage(err, 'Google sign-in verification failed.'));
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
          text: 'signin_with',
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
  }, [participant, eventState?.votingStatus, geoStatus, voter]);

  // Mount Cloudflare Turnstile widget when voter is signed in and has not voted yet.
  useEffect(() => {
    if (
      !participant ||
      eventState?.votingStatus !== 'active' ||
      (geoStatus && !geoStatus.votingAllowed) ||
      !voter ||
      voter.hasVoted ||
      voteSuccess ||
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
              setTurnstileError('Security challenge failed. Please reload the check.');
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
  }, [participant, eventState?.votingStatus, geoStatus, voter, voteSuccess]);

  const voterFormValidation = validateVoterInfoForm({
    fullName: fullNameInput,
    verifiedEmail: voter?.email ?? '',
    age: ageInput,
    residentialAddress: addressInput,
    phone: phoneInput,
  });

  const markTouched = (field: VoterInfoFieldName) => {
    setTouchedFields((prev) => ({ ...prev, [field]: true }));
  };

  const handleVoteSubmit = async () => {
    if (!participant || !voter || !turnstileToken || submittingVote) return;

    setSubmitAttempted(true);
    setVoteError(null);

    if (!voter.hasProfile && !voterFormValidation.valid) {
      setVoteError(
        'Please complete all mandatory voter information fields accurately before casting your vote.'
      );
      return;
    }

    setSubmittingVote(true);

    try {
      if (!voter.hasProfile) {
        try {
          const profileRes = await apiClient.post<{
            ok: boolean;
            profile: SavedVoterProfile;
          }>('/voter/profile', {
            fullName: voterFormValidation.normalized.fullName,
            email: voter.email,
            age: voterFormValidation.normalized.age,
            residentialAddress: voterFormValidation.normalized.residentialAddress,
            phone: voterFormValidation.normalized.phone,
          });

          setVoter((prev) =>
            prev
              ? {
                  ...prev,
                  name: profileRes.data.profile.fullName,
                  hasProfile: true,
                  profile: profileRes.data.profile,
                }
              : prev
          );
        } catch (profileErr) {
          const profileCode = getApiErrorCode(profileErr);
          if (profileCode === 'VOTER_PROFILE_ALREADY_EXISTS') {
            const existingRes = await apiClient.get<{
              ok: boolean;
              hasProfile: boolean;
              profile: SavedVoterProfile | null;
            }>('/voter/profile');
            if (existingRes.data.hasProfile && existingRes.data.profile) {
              setVoter((prev) =>
                prev
                  ? {
                      ...prev,
                      hasProfile: true,
                      profile: existingRes.data.profile,
                    }
                  : prev
              );
            } else {
              throw profileErr;
            }
          } else {
            throw profileErr;
          }
        }
      }

      // Target participant is strictly bound to URL :slug; never user-selectable.
      const res = await apiClient.post<{
        ok: boolean;
        vote: {
          voteId: string;
          influencerSlug: string;
          influencerName: string;
          votedAt: string;
          reviewStatus?: 'approved' | 'pending_review' | 'rejected';
          message?: string;
        };
      }>('/votes', {
        influencerSlug: participant.slug,
        turnstileToken,
        clientSignals: collectCoarseClientSignals(),
      });

      setVoteSuccess({
        voteId: res.data.vote.voteId,
        influencerName: res.data.vote.influencerName,
        votedAt: res.data.vote.votedAt,
        reviewStatus: res.data.vote.reviewStatus,
        message: res.data.vote.message,
      });
      setVoter((prev) =>
        prev
          ? {
              ...prev,
              hasVoted: true,
              votedAt: res.data.vote.votedAt,
              voteReviewStatus: res.data.vote.reviewStatus ?? 'approved',
            }
          : prev
      );
    } catch (err) {
      const code = getApiErrorCode(err);
      if (code === 'ALREADY_VOTED') {
        setVoter((prev) => (prev ? { ...prev, hasVoted: true } : prev));
      } else if (code === 'VOTER_PROFILE_REQUIRED') {
        setVoter((prev) =>
          prev ? { ...prev, hasProfile: false, profile: null } : prev
        );
        setVoteError(
          getApiErrorMessage(
            err,
            'Please complete all mandatory voter details before casting your vote.'
          )
        );
      } else if (
        code === 'VOTING_COUNTRY_NOT_ALLOWED' ||
        code === 'VOTING_ANONYMIZER_NOT_ALLOWED' ||
        code === 'VOTING_LOCATION_UNVERIFIED'
      ) {
        const message = getApiErrorMessage(
          err,
          'Voting is unavailable from your current network connection.'
        );
        setGeoStatus({
          votingAllowed: false,
          code,
          message,
        });
        setVoteError(message);
      } else if (
        code === 'EVENT_PAUSED' ||
        code === 'EVENT_CLOSED' ||
        code === 'EVENT_NOT_STARTED' ||
        code === 'INFLUENCER_NOT_APPROVED'
      ) {
        setVoteError(getApiErrorMessage(err, 'Voting is currently unavailable.'));
        void loadInitialData();
      } else {
        setVoteError(getApiErrorMessage(err, 'Could not submit your vote.'));
      }
      setTurnstileToken(null);
      if (window.turnstile && turnstileWidgetIdRef.current) {
        window.turnstile.reset(turnstileWidgetIdRef.current);
      }
    } finally {
      setSubmittingVote(false);
    }
  };

  const handleVoterLogout = async () => {
    await apiClient.post('/auth/voter/logout', {});
    setVoter(null);
    setFullNameInput('');
    setAgeInput('');
    setAddressInput('');
    setPhoneInput('');
    setTouchedFields({});
    setSubmitAttempted(false);
    setTurnstileToken(null);
    setVoteError(null);
  };

  return (
    <div className="min-h-screen bg-[#FAF6EE] px-3 py-8 text-[#1F1A17] sm:px-4 sm:py-14">
      <div className="mx-auto w-full max-w-4xl">
        <header className="mx-auto mb-6 max-w-lg text-center">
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
          <p className="mt-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-[#B4431F]">
            Official Participant Vote
          </p>
        </header>

        <LogoShowcase />

        <div className="mx-auto w-full max-w-lg">
        {loadingProfile ? (
          <div className="animate-pulse rounded-2xl border border-[#E5D8C0] bg-white p-8 text-center">
            <div className="mx-auto h-28 w-28 rounded-full bg-[#F3ECDE]" />
            <div className="mx-auto mt-4 h-6 w-48 rounded bg-[#E5D8C0]" />
            <div className="mx-auto mt-2 h-4 w-64 rounded bg-[#F3ECDE]" />
          </div>
        ) : profileError || !participant || !eventState ? (
          <section className="rounded-2xl border border-[#B4431F]/40 bg-white p-6 text-center shadow-xs sm:p-8">
            <h1 className="font-display text-3xl font-bold text-[#1F1A17]">
              Voting Profile Unavailable
            </h1>
            <p className="mt-2 text-sm text-[#4A4039]">
              {profileError ?? 'This participant link is invalid or not currently active.'}
            </p>
          </section>
        ) : (
          <article className="overflow-hidden rounded-2xl border border-[#E5D8C0] bg-white shadow-xs">
            {/* Single Participant Profile */}
            <div className="border-b border-[#E5D8C0] bg-[#F3ECDE]/50 px-6 py-8 text-center">
              <img
                src={participant.profilePhotoUrl}
                alt={participant.fullName}
                width={128}
                height={128}
                loading="eager"
                decoding="async"
                className="mx-auto h-32 w-32 rounded-full border-2 border-[#C58B2A]/60 object-cover shadow-xs"
              />
              <h1 className="mt-4 font-display text-3xl font-bold text-[#1F1A17] sm:text-4xl">
                {participant.fullName}
              </h1>
              {participant.awardCategory && participant.awardCategory !== 'Unassigned' ? (
                <p className="mt-2 inline-flex rounded-full border border-[#C58B2A]/50 bg-white px-3 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-[#8E3012]">
                  {participant.awardCategory}
                </p>
              ) : null}
              <div>
                <a
                  href={participant.instagramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-block text-xs font-semibold uppercase tracking-wider text-[#B4431F] hover:underline"
                >
                  View Instagram Profile {'\u2197'}
                </a>
              </div>
              {participant.bio ? (
                <p className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-[#4A4039]">
                  {participant.bio}
                </p>
              ) : null}
            </div>

            {/* Voting Controls Area */}
            <div className="space-y-5 p-5 sm:p-8">
              {eventState.votingStatus !== 'active' ? (
                <div className="rounded-xl border border-[#E5D8C0] bg-[#FAF6EE] p-5 text-center">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#8E3012]">
                    {eventState.votingStatus === 'scheduled'
                      ? 'Voting Opens Soon'
                      : eventState.votingStatus === 'paused'
                        ? 'Voting Temporarily Paused'
                        : 'Voting Has Closed'}
                  </p>
                  <p className="mt-2 text-sm text-[#4A4039]">
                    {eventState.votingStatus === 'scheduled'
                      ? `Official voting begins ${formatIstDateTime(eventState.startAt)} (IST).`
                      : eventState.votingStatus === 'paused'
                        ? eventState.pauseReason ||
                          'Voting is temporarily paused by event administrators.'
                        : `Official voting closed on ${formatIstDateTime(eventState.endAt)} (IST).`}
                  </p>
                </div>
              ) : voteSuccess ? (
                <div
                  className={`rounded-xl border p-5 text-center ${
                    voteSuccess.reviewStatus === 'pending_review'
                      ? 'border-amber-300 bg-amber-50'
                      : 'border-emerald-300 bg-emerald-50'
                  }`}
                >
                  <p
                    className={`text-xs font-semibold uppercase tracking-wider ${
                      voteSuccess.reviewStatus === 'pending_review'
                        ? 'text-amber-900'
                        : 'text-emerald-900'
                    }`}
                  >
                    {voteSuccess.reviewStatus === 'pending_review'
                      ? 'Vote Recorded · Pending Verification Review'
                      : 'Vote Recorded Successfully'}
                  </p>
                  <h2 className="mt-1 font-display text-2xl font-bold text-[#1F1A17]">
                    {voteSuccess.reviewStatus === 'pending_review'
                      ? `Thank you — your vote for ${voteSuccess.influencerName} is under review`
                      : `Thank you for voting for ${voteSuccess.influencerName}`}
                  </h2>
                  {voteSuccess.reviewStatus === 'pending_review' ? (
                    <p className="mt-2 text-xs leading-relaxed text-[#4A4039]">
                      {voteSuccess.message ||
                        'Your vote has been recorded cleanly and placed under verification review due to elevated shared-network or device activity. Official totals will include it once verified by an administrator.'}
                    </p>
                  ) : null}
                  <p className="mt-2 text-xs text-[#4A4039]">
                    Receipt ID: <span className="font-mono">{voteSuccess.voteId}</span> ·{' '}
                    {formatIstDateTime(voteSuccess.votedAt)}
                  </p>
                </div>
              ) : voter?.hasVoted ? (
                <div className="rounded-xl border border-[#C58B2A] bg-[#FAF6EE] p-5 text-center">
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#8E3012]">
                    {voter.voteReviewStatus === 'pending_review'
                      ? 'Vote Pending Verification Review'
                      : voter.voteReviewStatus === 'rejected'
                        ? 'Vote Excluded After Review'
                        : 'Already Voted'}
                  </p>
                  <h2 className="mt-1 font-display text-2xl font-bold text-[#1F1A17]">
                    {voter.voteReviewStatus === 'pending_review'
                      ? 'Vote Recorded · Awaiting Admin Review'
                      : 'One Vote Per Account Permitted'}
                  </h2>
                  <p className="mt-2 text-sm text-[#4A4039]">
                    {voter.voteReviewStatus === 'pending_review'
                      ? `Your Google account (${voter.email}) already submitted a vote in ${eventState.eventName} that is currently pending administrator verification review. Only one vote per Google account is permitted across the entire event.`
                      : voter.voteReviewStatus === 'rejected'
                        ? `Your Google account (${voter.email}) already submitted a vote that was excluded after verification review. Only one vote per Google account is permitted across the entire event.`
                        : `Your Google account (${voter.email}) has already cast a vote in ${eventState.eventName}. Only one vote per Google account is permitted across the entire event.`}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleVoterLogout()}
                    className="mt-4 rounded-md border border-[#E5D8C0] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#1F1A17]"
                  >
                    Sign Out
                  </button>
                </div>
              ) : geoStatus && !geoStatus.votingAllowed ? (
                <div
                  role="alert"
                  className="rounded-xl border border-[#B4431F]/40 bg-red-50/70 p-5 text-center"
                >
                  <p className="text-xs font-semibold uppercase tracking-wider text-[#8E3012]">
                    {geoStatus.code === 'VOTING_COUNTRY_NOT_ALLOWED'
                      ? 'Voting Restricted to India'
                      : geoStatus.code === 'VOTING_ANONYMIZER_NOT_ALLOWED'
                        ? 'Direct Connection Required'
                        : 'Location Verification Needed'}
                  </p>
                  <h2 className="mt-1 font-display text-2xl font-bold text-[#1F1A17]">
                    {geoStatus.code === 'VOTING_COUNTRY_NOT_ALLOWED'
                      ? 'Outside Eligible Region'
                      : geoStatus.code === 'VOTING_ANONYMIZER_NOT_ALLOWED'
                        ? 'VPN or Proxy Detected'
                        : 'Unable to Verify Region'}
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-[#4A4039]">
                    {geoStatus.message}
                  </p>
                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void loadInitialData()}
                      className="rounded-md border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold text-[#1F1A17] hover:border-[#B4431F]"
                    >
                      Retry Verification
                    </button>
                    {voter ? (
                      <button
                        type="button"
                        onClick={() => void handleVoterLogout()}
                        className="rounded-md border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold text-[#75685D] hover:text-[#1F1A17]"
                      >
                        Switch Account
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : !voter ? (
                <div className="space-y-4 text-center">
                  <p className="text-sm text-[#4A4039]">
                    Sign in with Google to cast your single verified vote for{' '}
                    <span className="font-semibold text-[#1F1A17]">
                      {participant.fullName}
                    </span>
                    .
                  </p>

                  {authError ? (
                    <div
                      role="alert"
                      className="rounded-lg border border-[#B4431F]/40 bg-red-50 px-4 py-3 text-xs text-[#8E3012]"
                    >
                      {authError}
                    </div>
                  ) : null}

                  {!clientEnv.googleClientId ? (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                      Google Sign-In is not configured (`VITE_GOOGLE_CLIENT_ID` is missing).
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2 overflow-hidden">
                      <div ref={googleBtnRef} className="max-w-full" />
                      {verifyingGoogle ? (
                        <p className="text-xs text-[#75685D]">
                          Verifying Google identity...
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#E5D8C0] bg-[#FAF6EE] px-4 py-2.5 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[#1F1A17]">
                        {voter.name}
                      </p>
                      <p className="truncate text-[#75685D]">{voter.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleVoterLogout()}
                      className="shrink-0 font-semibold text-[#B4431F] hover:underline"
                    >
                      Switch Account
                    </button>
                  </div>

                  {voter.hasProfile && voter.profile ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold uppercase tracking-wider text-emerald-900">
                          Mandatory Voter Details Verified
                        </p>
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                          Saved
                        </span>
                      </div>
                      <dl className="mt-3 grid gap-2 text-[#4A4039] sm:grid-cols-2">
                        <div>
                          <dt className="text-[10px] uppercase tracking-wider text-[#75685D]">
                            Full Name
                          </dt>
                          <dd className="font-semibold text-[#1F1A17]">
                            {voter.profile.fullName}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] uppercase tracking-wider text-[#75685D]">
                            Verified Email
                          </dt>
                          <dd className="truncate font-medium text-[#1F1A17]">
                            {voter.profile.verifiedEmail}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] uppercase tracking-wider text-[#75685D]">
                            Age
                          </dt>
                          <dd className="font-medium text-[#1F1A17]">
                            {voter.profile.age} years
                          </dd>
                        </div>
                        <div>
                          <dt className="text-[10px] uppercase tracking-wider text-[#75685D]">
                            Phone Number
                          </dt>
                          <dd className="font-medium text-[#1F1A17]">
                            {voter.profile.phone}
                          </dd>
                        </div>
                        <div className="sm:col-span-2">
                          <dt className="text-[10px] uppercase tracking-wider text-[#75685D]">
                            Full Residential Address
                          </dt>
                          <dd className="font-medium text-[#1F1A17]">
                            {voter.profile.residentialAddress}
                          </dd>
                        </div>
                      </dl>
                    </div>
                  ) : (
                    <div className="space-y-4 rounded-xl border border-[#E5D8C0] bg-[#FAF6EE]/60 p-4 sm:p-5">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-[#B4431F]">
                          Required Step Before Voting
                        </p>
                        <h2 className="mt-0.5 font-display text-xl font-bold text-[#1F1A17]">
                          Mandatory Voter Information
                        </h2>
                        <p className="mt-1 text-xs leading-relaxed text-[#5A4F46]">
                          All five fields are mandatory. Your verified Google account email
                          is locked automatically.
                        </p>
                      </div>

                      <div className="grid gap-3.5 sm:grid-cols-2">
                        <div className="sm:col-span-2">
                          <label
                            htmlFor="voter-full-name"
                            className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                          >
                            Full Name <span className="text-[#B4431F]">*</span>
                          </label>
                          <input
                            id="voter-full-name"
                            type="text"
                            required
                            value={fullNameInput}
                            disabled={submittingVote}
                            onBlur={() => markTouched('fullName')}
                            onChange={(e) => setFullNameInput(e.target.value)}
                            placeholder="Enter your full legal name"
                            className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2.5 text-sm text-[#1F1A17] focus:border-[#B4431F] focus:outline-none"
                          />
                          {(touchedFields.fullName || submitAttempted) &&
                          voterFormValidation.errors.fullName ? (
                            <p className="mt-1 text-xs font-medium text-[#8E3012]">
                              {voterFormValidation.errors.fullName}
                            </p>
                          ) : null}
                        </div>

                        <div className="sm:col-span-2">
                          <div className="flex items-center justify-between gap-2">
                            <label
                              htmlFor="voter-verified-email"
                              className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                            >
                              Verified Email Address <span className="text-[#B4431F]">*</span>
                            </label>
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-emerald-800">
                              Read-Only · Google Verified
                            </span>
                          </div>
                          <input
                            id="voter-verified-email"
                            type="email"
                            readOnly
                            value={voter.email}
                            aria-readonly="true"
                            className="mt-1 w-full cursor-not-allowed rounded-lg border border-[#E5D8C0] bg-[#F3ECDE]/70 px-3 py-2.5 text-sm text-[#4A4039] focus:outline-none"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="voter-age"
                            className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                          >
                            Age (18+) <span className="text-[#B4431F]">*</span>
                          </label>
                          <input
                            id="voter-age"
                            type="text"
                            inputMode="numeric"
                            required
                            value={ageInput}
                            disabled={submittingVote}
                            onBlur={() => markTouched('age')}
                            onChange={(e) => setAgeInput(e.target.value)}
                            placeholder="18 or above"
                            className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2.5 text-sm text-[#1F1A17] focus:border-[#B4431F] focus:outline-none"
                          />
                          {(touchedFields.age || submitAttempted) &&
                          voterFormValidation.errors.age ? (
                            <p className="mt-1 text-xs font-medium text-[#8E3012]">
                              {voterFormValidation.errors.age}
                            </p>
                          ) : null}
                        </div>

                        <div>
                          <label
                            htmlFor="voter-phone"
                            className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                          >
                            Indian Phone Number <span className="text-[#B4431F]">*</span>
                          </label>
                          <input
                            id="voter-phone"
                            type="tel"
                            required
                            value={phoneInput}
                            disabled={submittingVote}
                            onBlur={() => markTouched('phone')}
                            onChange={(e) => setPhoneInput(e.target.value)}
                            placeholder="+91 98765 43210"
                            className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2.5 text-sm text-[#1F1A17] focus:border-[#B4431F] focus:outline-none"
                          />
                          {(touchedFields.phone || submitAttempted) &&
                          voterFormValidation.errors.phone ? (
                            <p className="mt-1 text-xs font-medium text-[#8E3012]">
                              {voterFormValidation.errors.phone}
                            </p>
                          ) : null}
                        </div>

                        <div className="sm:col-span-2">
                          <label
                            htmlFor="voter-address"
                            className="block text-xs font-semibold uppercase tracking-wider text-[#4A4039]"
                          >
                            Full Residential Address <span className="text-[#B4431F]">*</span>
                          </label>
                          <textarea
                            id="voter-address"
                            rows={3}
                            required
                            value={addressInput}
                            disabled={submittingVote}
                            onBlur={() => markTouched('residentialAddress')}
                            onChange={(e) => setAddressInput(e.target.value)}
                            placeholder="House/Flat No., Street, Locality, City, State & PIN Code"
                            className="mt-1 w-full rounded-lg border border-[#E5D8C0] bg-white px-3 py-2 text-sm text-[#1F1A17] focus:border-[#B4431F] focus:outline-none"
                          />
                          {(touchedFields.residentialAddress || submitAttempted) &&
                          voterFormValidation.errors.residentialAddress ? (
                            <p className="mt-1 text-xs font-medium text-[#8E3012]">
                              {voterFormValidation.errors.residentialAddress}
                            </p>
                          ) : null}
                        </div>
                      </div>

                      <div
                        role="note"
                        className="rounded-lg border border-[#E5D8C0] bg-white px-3.5 py-2.5 text-[11px] leading-relaxed text-[#5A4F46]"
                      >
                        <strong className="text-[#1F1A17]">Voter Privacy Notice:</strong>{' '}
                        Your age, Indian phone number, residential address, and verified identity
                        are collected solely to verify adult voter eligibility and protect the
                        integrity of Ayodhya Mahotsav public polling. Your personal information is
                        stored encrypted, restricted strictly to authorized event administrators,
                        and never published on public pages or leaderboards.
                      </div>
                    </div>
                  )}

                  {voteError ? (
                    <div
                      role="alert"
                      className="rounded-lg border border-[#B4431F]/40 bg-red-50 px-4 py-3 text-xs text-[#8E3012]"
                    >
                      {voteError}
                    </div>
                  ) : null}

                  {!clientEnv.turnstileSiteKey ? (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                      Cloudflare Turnstile is not configured (`VITE_TURNSTILE_SITE_KEY` is missing).
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2 overflow-hidden">
                      <div ref={turnstileBoxRef} className="max-w-full" />
                      {turnstileError ? (
                        <p className="text-xs text-[#8E3012]">{turnstileError}</p>
                      ) : null}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={
                      submittingVote ||
                      !turnstileToken ||
                      (!voter.hasProfile && !voterFormValidation.valid)
                    }
                    onClick={() => void handleVoteSubmit()}
                    className="w-full rounded-lg bg-[#B4431F] px-4 py-3.5 text-xs font-semibold uppercase tracking-[0.14em] text-[#FAF6EE] hover:bg-[#8E3012] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {submittingVote
                      ? 'Submitting Verified Details & Vote...'
                      : !voter.hasProfile && !voterFormValidation.valid
                        ? 'Complete All Mandatory Fields to Vote'
                        : `Cast Vote for ${participant.fullName}`}
                  </button>
                </div>
              )}

              <p className="border-t border-[#E5D8C0] pt-4 text-center text-[11px] leading-relaxed text-[#75685D]">
                One vote per Google account across {eventState.eventName} (18 Dec 2026 – 6
                Jan 2027, Asia/Kolkata), limited to eligible voters in India. Protected by
                Turnstile bot checks and anti-abuse safeguards.
              </p>
            </div>
          </article>
        )}
        </div>
      </div>
    </div>
  );
}
