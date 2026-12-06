'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type KeyRoundProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: {
      initial: { rotate: 0, scale: 1 },
      animate: {
        rotate: [0, -12, 0],
        scale: [1, 0.95, 1],
        transition: { duration: 0.6, ease: 'easeInOut' },
      },
    },
  } satisfies Record<string, Variants>,
  wiggle: {
    group: {
      initial: { rotate: 0 },
      animate: {
        rotate: [0, -6, 6, -6, 0],
        transition: { duration: 0.5, ease: 'easeInOut' },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const KeyRound = createAnimatedIcon('KeyRound', animations, (variants, playback) => (
  <motion.g variants={variants.group} {...playback}>
    <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
    <circle cx={16.5} cy={7.5} r={0.5} />
  </motion.g>
));

export {
  animations,
  KeyRound,
  KeyRound as KeyRoundIcon,
  type KeyRoundProps,
  type KeyRoundProps as KeyRoundIconProps,
};
