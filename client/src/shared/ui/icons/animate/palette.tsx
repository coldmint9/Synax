'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type PaletteProps = IconProps<keyof typeof animations>;

function showDab(delay: number) {
  return {
    initial: { opacity: 1 },
    animate: {
      opacity: [0, 1],
      transition: { duration: 0.3, delay, ease: 'easeOut' },
    },
  } satisfies Variants;
}

const animations = {
  default: {
    board: {},
    dab1: showDab(0.38),
    dab2: showDab(0.52),
    dab3: showDab(0.1),
    dab4: showDab(0.24),
  } satisfies Record<string, Variants>,
} as const;

const Palette = createAnimatedIcon('Palette', animations, (variants, playback) => (
  <>
    <motion.path
      d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z"
      variants={variants.board}
      {...playback}
    />
    <motion.circle
      cx="13.5"
      cy="6.5"
      r=".5"
      fill="currentColor"
      variants={variants.dab1}
      {...playback}
    />
    <motion.circle
      cx="17.5"
      cy="10.5"
      r=".5"
      fill="currentColor"
      variants={variants.dab2}
      {...playback}
    />
    <motion.circle
      cx="6.5"
      cy="12.5"
      r=".5"
      fill="currentColor"
      variants={variants.dab3}
      {...playback}
    />
    <motion.circle
      cx="8.5"
      cy="7.5"
      r=".5"
      fill="currentColor"
      variants={variants.dab4}
      {...playback}
    />
  </>
));

export {
  animations,
  Palette,
  Palette as PaletteIcon,
  type PaletteProps,
  type PaletteProps as PaletteIconProps,
};
