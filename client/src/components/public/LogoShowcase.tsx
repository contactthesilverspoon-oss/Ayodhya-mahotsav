import gsap from 'gsap';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  COMMUNITY_LOGOS,
  COMMUNITY_SHOWCASE_HEADER,
  type CommunityLogoItem,
} from '../../constants/communityLogos';

export function LogoShowcase() {
  const sectionRef = useRef<HTMLElement | null>(null);
  const cardButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const lastTriggerIndexRef = useRef<number | null>(null);
  const hasAnimatedRef = useRef(false);

  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const activeLogo: CommunityLogoItem | null =
    selectedIndex !== null ? COMMUNITY_LOGOS[selectedIndex] ?? null : null;

  const openModal = useCallback((index: number) => {
    lastTriggerIndexRef.current = index;
    setSelectedIndex(index);
  }, []);

  const closeModal = useCallback(() => {
    setSelectedIndex(null);
    const restoreIndex = lastTriggerIndexRef.current;
    if (restoreIndex !== null) {
      window.requestAnimationFrame(() => {
        cardButtonRefs.current[restoreIndex]?.focus();
      });
    }
  }, []);

  const showPrevious = useCallback(() => {
    setSelectedIndex((prev) =>
      prev === null
        ? 0
        : (prev - 1 + COMMUNITY_LOGOS.length) % COMMUNITY_LOGOS.length
    );
  }, []);

  const showNext = useCallback(() => {
    setSelectedIndex((prev) =>
      prev === null ? 0 : (prev + 1) % COMMUNITY_LOGOS.length
    );
  }, []);

  useEffect(() => {
    const sectionEl = sectionRef.current;
    const cards = cardButtonRefs.current.filter(
      (el): el is HTMLButtonElement => el !== null
    );
    if (!sectionEl || cards.length === 0) {
      return;
    }

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      return;
    }

    const ctx = gsap.context(() => {
      const playEntrance = () => {
        if (hasAnimatedRef.current) {
          return;
        }
        hasAnimatedRef.current = true;
        gsap.fromTo(
          cards,
          { autoAlpha: 0, y: 14 },
          {
            autoAlpha: 1,
            y: 0,
            duration: 0.45,
            stagger: 0.065,
            ease: 'power2.out',
            clearProps: 'opacity,visibility,transform',
          }
        );
      };

      const rect = sectionEl.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.96) {
        playEntrance();
        return;
      }

      if (typeof IntersectionObserver === 'undefined') {
        playEntrance();
        return;
      }

      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            playEntrance();
          }
        },
        { threshold: 0.12 }
      );

      observer.observe(sectionEl);
      return () => observer.disconnect();
    }, sectionRef);

    return () => {
      ctx.revert();
    };
  }, []);

  useEffect(() => {
    if (selectedIndex === null) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeModal();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        showPrevious();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        showNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [selectedIndex, closeModal, showPrevious, showNext]);

  return (
    <>
      <section
        ref={sectionRef}
        aria-labelledby="community-showcase-heading"
        className="mb-8 rounded-2xl border border-[#E5D8C0] bg-[#F3ECDE]/55 px-4 py-6 shadow-2xs sm:px-6 sm:py-7"
      >
        <div className="mb-5 text-center">
          <div
            aria-hidden="true"
            className="mx-auto mb-2.5 flex items-center justify-center gap-3"
          >
            <span className="h-px w-8 bg-[#C58B2A]/60" />
            <span className="h-1.5 w-1.5 rotate-45 bg-[#C58B2A]" />
            <span className="h-px w-8 bg-[#C58B2A]/60" />
          </div>
          <h2
            id="community-showcase-heading"
            className="font-display text-2xl font-bold tracking-tight text-[#1F1A17] sm:text-[28px]"
          >
            {COMMUNITY_SHOWCASE_HEADER.title}
          </h2>
          <p className="mt-1 text-xs font-medium text-[#5A4F46] sm:text-sm">
            {COMMUNITY_SHOWCASE_HEADER.subtitle}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-5 md:gap-3.5">
          {COMMUNITY_LOGOS.map((logo, index) => {
            const isLastOddMobile = index === COMMUNITY_LOGOS.length - 1;
            return (
              <button
                key={logo.id}
                ref={(el) => {
                  cardButtonRefs.current[index] = el;
                }}
                type="button"
                onClick={() => openModal(index)}
                aria-label={`View ${logo.name} logo`}
                className={`group flex h-full cursor-pointer flex-col items-center justify-between rounded-xl border border-[#E5D8C0] bg-white p-3 text-center shadow-2xs transition-[transform,border-color,background-color,box-shadow] duration-300 ease-out hover:-translate-y-1 hover:border-[#C58B2A]/80 hover:bg-[#FFFDF9] hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B4431F] active:translate-y-0 motion-reduce:transform-none motion-reduce:transition-none sm:p-3.5 ${
                  isLastOddMobile
                    ? 'col-span-2 mx-auto w-[calc(50%-0.375rem)] md:col-span-1 md:mx-0 md:w-full'
                    : 'w-full'
                }`}
              >
                <div className="flex h-24 w-full items-center justify-center rounded-lg bg-white p-2 sm:h-24">
                  <img
                    src={logo.src}
                    alt={logo.name}
                    width={logo.width}
                    height={logo.height}
                    loading="lazy"
                    decoding="async"
                    className="max-h-full max-w-full object-contain transition-transform duration-300 ease-out group-hover:scale-[1.04] motion-reduce:transform-none motion-reduce:transition-none"
                  />
                </div>
                <span className="mt-2.5 flex min-h-[2.25rem] w-full items-center justify-center border-t border-[#F3ECDE] pt-2 text-xs font-semibold leading-snug text-[#1F1A17] transition-colors duration-200 group-hover:text-[#8E3012] sm:text-[13px]">
                  {logo.name}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {activeLogo ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F1A17]/70 p-4 backdrop-blur-[2px]"
          onClick={closeModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="logo-showcase-modal-title"
            className="relative w-full max-w-lg rounded-2xl border border-[#E5D8C0] bg-[#FAF6EE] p-5 shadow-xl sm:p-7"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between gap-3">
              <span className="text-xs font-semibold tracking-wider text-[#75685D]">
                {(selectedIndex ?? 0) + 1} / {COMMUNITY_LOGOS.length}
              </span>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={closeModal}
                aria-label="Close logo preview"
                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[#E5D8C0] bg-white text-base font-semibold text-[#1F1A17] transition-colors hover:border-[#B4431F] hover:text-[#B4431F] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B4431F]"
              >
                ×
              </button>
            </div>

            <div className="flex min-h-[220px] w-full items-center justify-center rounded-xl border border-[#E5D8C0] bg-white p-6 sm:min-h-[280px] sm:p-8">
              <img
                src={activeLogo.src}
                alt={activeLogo.name}
                width={activeLogo.width}
                height={activeLogo.height}
                decoding="async"
                className="max-h-[45vh] max-w-full object-contain"
              />
            </div>

            <h3
              id="logo-showcase-modal-title"
              className="mt-4 text-center font-display text-2xl font-bold text-[#1F1A17] sm:text-3xl"
            >
              {activeLogo.name}
            </h3>

            <div className="mt-5 flex items-center justify-between gap-3 border-t border-[#E5D8C0] pt-4">
              <button
                type="button"
                onClick={showPrevious}
                className="cursor-pointer rounded-lg border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold text-[#1F1A17] transition-colors hover:border-[#C58B2A] hover:text-[#8E3012] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B4431F]"
              >
                Previous
              </button>
              <button
                type="button"
                onClick={showNext}
                className="cursor-pointer rounded-lg border border-[#E5D8C0] bg-white px-4 py-2 text-xs font-semibold text-[#1F1A17] transition-colors hover:border-[#C58B2A] hover:text-[#8E3012] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#B4431F]"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
