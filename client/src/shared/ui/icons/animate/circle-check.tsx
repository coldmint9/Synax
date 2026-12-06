'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { drawCheck } from './glyph-motion';

type CircleCheckProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    circle: {},
    path: drawCheck(),
  } satisfies Record<string, Variants>,
} as const;

const CircleCheck = createAnimatedIcon('CircleCheck', animations, (variants, playback) => (
  <>
    <motion.circle
      cx="12"
      cy="12"
      r="10"
      variants={variants.circle}
      {...playback}
    />
    <motion.path
      d="m9 12 2 2 4-4"
      variants={variants.path}
      {...playback}
    />
  </>
));

export {
  animations,
  CircleCheck,
  CircleCheck as CircleCheckIcon,
  type CircleCheckProps,
  type CircleCheckProps as CircleCheckIconProps,
};
