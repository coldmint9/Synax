'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type Clock3Props = IconProps<keyof typeof animations>;

const animations = {
  default: {
    circle: {},
    line1: {
      initial: {
        rotate: 0,
        transition: { ease: 'easeInOut', duration: 0.6 },
      },
      animate: {
        transformOrigin: 'bottom left',
        rotate: [0, 20, 0],
        transition: { ease: 'easeInOut', duration: 0.6 },
      },
    },
    line2: {
      initial: {
        rotate: 0,
        transition: { ease: 'easeInOut', duration: 0.6 },
      },
      animate: {
        transformOrigin: 'bottom left',
        rotate: 360,
        transition: { ease: 'easeInOut', duration: 0.6 },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const Clock3 = createAnimatedIcon('Clock3', animations, (variants, playback) => (
  <>
    <motion.circle
      cx={12}
      cy={12}
      r={10}
      variants={variants.circle}
      {...playback}
    />
    <motion.line
      x1={16.5}
      y1={12}
      x2={12}
      y2={12}
      variants={variants.line1}
      {...playback}
    />
    <motion.line
      x1={12}
      y1={6}
      x2={12}
      y2={12}
      variants={variants.line2}
      {...playback}
    />
  </>
));

export {
  animations,
  Clock3,
  Clock3 as Clock3Icon,
  type Clock3Props,
  type Clock3Props as Clock3IconProps,
};
