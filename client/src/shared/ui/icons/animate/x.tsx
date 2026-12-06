'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { quarterTurn } from './glyph-motion';

type XProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    line1: quarterTurn(),
    line2: quarterTurn(0.1),
  } satisfies Record<string, Variants>,
  plus: {
    line1: {
      initial: {
        rotate: 0,
        x1: 6,
        y1: 18,
        x2: 18,
        y2: 6,
        transition: { ease: 'easeInOut', duration: 0.3, delay: 0.1 },
      },
      animate: {
        rotate: 45,
        x1: 7.1,
        y1: 16.9,
        x2: 16.9,
        y2: 7.1,
        transition: { ease: 'easeInOut', duration: 0.3, delay: 0.1 },
      },
    },
    line2: {
      initial: {
        rotate: 0,
        x1: 6,
        y1: 6,
        x2: 18,
        y2: 18,
        transition: { ease: 'easeInOut', duration: 0.3 },
      },
      animate: {
        rotate: 45,
        x1: 7.1,
        y1: 7.1,
        x2: 16.9,
        y2: 16.9,
        transition: { ease: 'easeInOut', duration: 0.3 },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const X = createAnimatedIcon('X', animations, (variants, playback) => (
  <>
    <motion.line
      x1={6}
      y1={18}
      x2={18}
      y2={6}
      variants={variants.line1}
      {...playback}
    />
    <motion.line
      x1={6}
      y1={6}
      x2={18}
      y2={18}
      variants={variants.line2}
      {...playback}
    />
  </>
));

export { animations, X, X as XIcon, type XProps, type XProps as XIconProps };
