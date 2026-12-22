import { motion } from 'motion/react';
import { MATRIX_GLYPHS, ScanPosition } from './bootFrames';

interface PixelGlyphProps {
  text: string;
  scanPosition: ScanPosition;
  step: number;
}

export function PixelGlyph({ text, scanPosition, step }: PixelGlyphProps) {
  const chars = text.split('');
  const isResolved = step === 9;

  return (
    <motion.div
      key={`${step}-${text}`}
      initial={{ opacity: 0.4, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{
        opacity: 0,
        scale: 1.04,
        filter: 'blur(2px)',
        transition: { duration: 0.14, ease: 'easeIn' },
      }}
      transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
      className="boot-glyph"
      aria-label={text}
    >
      {chars.map((char, charIdx) => {
        const rows = MATRIX_GLYPHS[char] ?? MATRIX_GLYPHS['/'];
        return (
          <div key={`${charIdx}-${char}`} className="boot-glyph-char">
            {rows.map((rowStr, rowIdx) =>
              rowStr.split('').map((cell, colIdx) => {
                const isOn = cell === '#';
                const directionalRow =
                  scanPosition === 'bottom' ? rowIdx : 6 - rowIdx;
                const delay =
                  charIdx * 0.04 + directionalRow * 0.02 + colIdx * 0.01;

                return (
                  <div key={`${rowIdx}-${colIdx}`} className="boot-cell">
                    {/* Subtle unlit LED matrix backing */}
                    <span aria-hidden="true" className="boot-cell-back" />

                    {isOn && (
                      <motion.span
                        initial={{
                          opacity: 0,
                          scale: 0.4,
                          backgroundColor: '#ffffff',
                        }}
                        animate={{
                          opacity: 1,
                          scale: [0.4, 1.18, 1],
                          backgroundColor: ['#ffffff', '#e9d5ff', '#cfa8ff'],
                        }}
                        transition={{
                          duration: 0.32,
                          delay,
                          times: [0, 0.45, 1],
                          ease: [0.22, 1, 0.36, 1],
                        }}
                        className={`boot-pixel ${isResolved ? 'resolved' : ''}`}
                      />
                    )}
                  </div>
                );
              }),
            )}
          </div>
        );
      })}
    </motion.div>
  );
}
