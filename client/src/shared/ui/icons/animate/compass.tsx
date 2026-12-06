'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { rotatePastTarget } from './glyph-motion';

type CompassProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path: rotatePastTarget(95, 75, 0.7),
    circle: {},
  } satisfies Record<string, Variants>,
  'default-loop': {
    path: {
      initial: {
        rotate: 0,
      },
      animate: {
        rotate: [0, 95, 75, -20, 0],
        transition: {
          duration: 1.4,
          ease: 'easeInOut',
        },
      },
    },
    circle: {},
  } satisfies Record<string, Variants>,
} as const;

const Compass = createAnimatedIcon('Compass', animations, (variants, playback) => (
  <>
    <motion.path
      d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"
      variants={variants.path}
      {...playback}
    />
    <motion.circle
      cx={12}
      cy={12}
      r={10}
      variants={variants.circle}
      {...playback}
    />
  </>
));

export {
  animations,
  Compass,
  Compass as CompassIcon,
  type CompassProps,
  type CompassProps as CompassIconProps,
};
