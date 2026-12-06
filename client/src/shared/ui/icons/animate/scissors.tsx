'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { rotatePastTarget } from './glyph-motion';

type ScissorsProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group1: rotatePastTarget(-26, 0, 0.6),
    group2: rotatePastTarget(26, 0, 0.6),
    path1: {},
    path2: {},
    path3: {},
  } satisfies Record<string, Variants>,
} as const;

const Scissors = createAnimatedIcon('Scissors', animations, (variants, playback) => (
  <>
    <motion.g variants={variants.group1} {...playback}>
      <motion.circle
        cx="6"
        cy="6"
        r="3"
        variants={variants.circle1}
        {...playback}
      />
      <motion.path
        d="M8.12 8.12 12 12"
        variants={variants.path1}
        {...playback}
      />
      <motion.path
        d="M14.8 14.8 20 20"
        variants={variants.path2}
        {...playback}
      />
    </motion.g>
    <motion.g variants={variants.group2} {...playback}>
      <motion.circle
        cx="6"
        cy="18"
        r="3"
        variants={variants.circle2}
        {...playback}
      />
      <motion.path
        d="M20 4 8.12 15.88"
        variants={variants.path3}
        {...playback}
      />
    </motion.g>
  </>
));

export {
  animations,
  Scissors,
  Scissors as ScissorsIcon,
  type ScissorsProps,
  type ScissorsProps as ScissorsIconProps,
};
