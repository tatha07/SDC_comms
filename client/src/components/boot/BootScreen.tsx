import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BOOT_FRAMES } from './bootFrames';
import { PixelGlyph } from './PixelGlyph';
import { ScrambleText } from './ScrambleText';
import './boot.css';

function Chevron({
  direction,
  isResolved,
}: {
  direction: 'left' | 'right';
  isResolved: boolean;
}) {
  return (
    <motion.svg
      viewBox="0 0 28 32"
      fill="none"
      aria-hidden="true"
      animate={{
        scale: isResolved ? [1, 1.08, 1] : 1,
      }}
      transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      className={`boot-chevron ${isResolved ? 'resolved' : ''}`}
    >
      {direction === 'left' ? (
        <path
          d="M23 5L5 16L23 27"
          stroke="currentColor"
          strokeWidth="4.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="M5 5L23 16L5 27"
          stroke="currentColor"
          strokeWidth="4.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </motion.svg>
  );
}

/**
 * The club's official boot loading animation, played once on app start.
 * Always dark — it is the signature boot screen, independent of the app theme.
 * Click anywhere or press Escape to skip.
 */
export default function BootScreen({ onComplete }: { onComplete: () => void }) {
  const [frameIndex, setFrameIndex] = useState(0);
  const finished = useRef(false);

  const complete = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    onComplete();
  }, [onComplete]);

  const currentFrame = BOOT_FRAMES[frameIndex];
  const isCompact = currentFrame.step === 1;
  const isScanTop = currentFrame.scanPosition === 'top';
  const isResolved = currentFrame.step === 9;

  // Advance frames 1 -> 9 once; after the last frame plays out its duration, finish.
  useEffect(() => {
    const timer = window.setTimeout(
      frameIndex + 1 >= BOOT_FRAMES.length ? complete : () => setFrameIndex(frameIndex + 1),
      currentFrame.durationMs,
    );
    return () => window.clearTimeout(timer);
  }, [frameIndex, currentFrame.durationMs, complete]);

  // Escape skips the sequence.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') complete();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [complete]);

  return (
    <div className="boot-screen" onClick={complete} aria-label="Loading — click to skip">
      {/* Breathing ambient bloom */}
      <motion.div
        aria-hidden="true"
        animate={{
          opacity: isResolved ? 0.95 : [0.45, 0.65, 0.45],
          scale: isResolved ? 1.18 : [0.98, 1.04, 0.98],
        }}
        transition={
          isResolved
            ? { duration: 0.5, ease: 'easeOut' }
            : { duration: 4, repeat: Infinity, ease: 'easeInOut' }
        }
        className="boot-bloom"
      />

      {/* Center Decoder Stage */}
      <section
        aria-live="polite"
        aria-label={`Loading ${currentFrame.glyph}`}
        className="boot-stage"
      >
        {/* Top Label: LOADING */}
        <div className="boot-top-label">
          <ScrambleText text="LOADING" />
        </div>

        {/* Decoder Display */}
        <motion.div
          animate={{
            scale: isCompact ? 0.985 : isResolved ? [1, 1.018, 1] : 1,
          }}
          transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
          className="boot-decoder"
        >
          {/* Lock-in bloom on frame 9 */}
          <AnimatePresence>
            {isResolved && (
              <motion.div
                key="lock-bloom"
                aria-hidden="true"
                initial={{ opacity: 0.65, scale: 0.7 }}
                animate={{ opacity: 0, scale: 1.4 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.85, ease: [0.16, 1, 0.3, 1] }}
                className="boot-lock-bloom"
              />
            )}
          </AnimatePresence>

          {/* Glowing scan line + phosphor wake */}
          <motion.div
            aria-hidden="true"
            initial={false}
            animate={{
              top: isScanTop ? '14px' : 'calc(100% - 16px)',
            }}
            transition={{
              duration: 0.48,
              ease: [0.22, 1, 0.36, 1],
            }}
            className="boot-scanline"
          >
            {/* Soft beam wake */}
            <motion.div
              key={currentFrame.step}
              initial={{ opacity: 0.75, scaleY: 1 }}
              animate={{ opacity: 0.15, scaleY: 0.4 }}
              transition={{ duration: 0.55, ease: 'easeOut' }}
              className={`boot-scan-wake ${isScanTop ? 'wake-top' : 'wake-bottom'}`}
            />
            {/* Crisp core beam */}
            <div className="boot-scan-core" />
          </motion.div>

          {/* Expanding chevrons + central dot-matrix glyph */}
          <div className="boot-decoder-inner">
            <motion.div
              initial={false}
              animate={{ width: isCompact ? 124 : '100%' }}
              transition={{
                type: 'spring',
                stiffness: 240,
                damping: 24,
                mass: 0.9,
              }}
              className="boot-chevron-row"
            >
              <Chevron direction="left" isResolved={isResolved} />

              <div className="boot-glyph-wrap">
                <AnimatePresence mode="wait">
                  <PixelGlyph
                    key={currentFrame.step}
                    text={currentFrame.glyph}
                    scanPosition={currentFrame.scanPosition}
                    step={currentFrame.step}
                  />
                </AnimatePresence>
              </div>

              <Chevron direction="right" isResolved={isResolved} />
            </motion.div>
          </div>
        </motion.div>

        {/* Bottom footer text */}
        <p className="boot-footer">LOADING &nbsp;/ &nbsp;S &nbsp;· &nbsp;D &nbsp;· &nbsp;C</p>
      </section>
    </div>
  );
}
