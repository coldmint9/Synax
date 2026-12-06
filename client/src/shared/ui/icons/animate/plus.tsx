'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { quarterTurn } from './glyph-motion';

type PlusProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    line1: quarterTurn(0.1),
    line2: quarterTurn(),
  } satisfies Record<string, Variants>,
  x: {
    line1: {
      initial: {
        rotate: 0,
        x1: 12,
        y1: 19,
        x2: 12,
        y2: 5,
        transition: { ease: 'easeInOut', duration: 0.3, delay: 0.1 },
      },
      animate: {
        rotate: 45,
        x1: 12,
        y1: 20.5,
        x2: 12,
        y2: 3.5,
        transition: { ease: 'easeInOut', duration: 0.3, delay: 0.1 },
      },
    },
    line2: {
      initial: {
        rotate: 0,
        x1: 5,
        y1: 12,
        x2: 19,
        y2: 12,
        transition: { ease: 'easeInOut', duration: 0.3 },
      },
      animate: {
        rotate: 45,
        x1: 3.5,
        y1: 12,
        x2: 20.5,
        y2: 12,
        transition: { ease: 'easeInOut', duration: 0.3 },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const Plus = createAnimatedIcon('Plus', animations, (variants, playback) => (
  <>
    <motion.line
      x1={12}
      y1={19}
      x2={12}
      y2={5}
      variants={variants.line1}
      {...playback}
    />
    <motion.line
      x1={5}
      y1={12}
      x2={19}
      y2={12}
      variants={variants.line2}
      {...playback}
    />
  </>
));

export {
  animations,
  Plus,
  Plus as PlusIcon,
  type PlusProps,
  type PlusProps as PlusIconProps,
};
