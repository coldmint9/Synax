'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type SunProps = IconProps<keyof typeof animations>;

const animations = {
  default: (() => {
    const animation: Record<string, Variants> = {
      circle: {},
    };

    for (let i = 1; i <= 8; i++) {
      animation[`line${i}`] = {
        initial: { opacity: 1, scale: 1 },
        animate: {
          opacity: [0, 1],
          pathLength: [0, 1],
          transition: {
            duration: 0.6,
            ease: 'easeInOut',
            delay: (i - 1) * 0.15,
          },
        },
      };
    }

    return animation;
  })() satisfies Record<string, Variants>,
} as const;

const Sun = createAnimatedIcon('Sun', animations, (variants, playback) => (
  <>
    <motion.circle
      cx="12"
      cy="12"
      r="4"
      variants={variants.circle}
      {...playback}
    />
    <motion.line
      x1="12"
      y1="4"
      x2="12"
      y2="2"
      variants={variants.line1}
      {...playback}
    />
    <motion.line
      x1="17.7"
      y1="6.3"
      x2="19.1"
      y2="4.9"
      variants={variants.line2}
      {...playback}
    />
    <motion.line
      x1="20"
      y1="12"
      x2="22"
      y2="12"
      variants={variants.line3}
      {...playback}
    />
    <motion.line
      x1="17.7"
      y1="17.7"
      x2="19.1"
      y2="19.1"
      variants={variants.line4}
      {...playback}
    />
    <motion.line
      x1="12"
      y1="20"
      x2="12"
      y2="22"
      variants={variants.line5}
      {...playback}
    />
    <motion.line
      x1="6.3"
      y1="17.7"
      x2="4.9"
      y2="19.1"
      variants={variants.line6}
      {...playback}
    />
    <motion.line
      x1="4"
      y1="12"
      x2="2"
      y2="12"
      variants={variants.line7}
      {...playback}
    />
    <motion.line
      x1="6.3"
      y1="6.3"
      x2="4.9"
      y2="4.9"
      variants={variants.line8}
      {...playback}
    />
  </>
), 'controls');

export {
  animations,
  Sun,
  Sun as SunIcon,
  type SunProps,
  type SunProps as SunIconProps,
};
