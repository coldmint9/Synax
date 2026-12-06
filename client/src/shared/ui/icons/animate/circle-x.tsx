'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { quarterTurn } from './glyph-motion';

type CircleXProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    circle: {},
    line1: quarterTurn(),
    line2: quarterTurn(0.1),
  } satisfies Record<string, Variants>,
} as const;

const CircleX = createAnimatedIcon('CircleX', animations, (variants, playback) => (
  <>
    <motion.circle
      cx={12}
      cy={12}
      r={10}
      variants={variants.circle}
      {...playback}
    />
    <motion.line
      x1={9}
      y1={15}
      x2={15}
      y2={9}
      variants={variants.line1}
      {...playback}
    />
    <motion.line
      x1={9}
      y1={9}
      x2={15}
      y2={15}
      variants={variants.line2}
      {...playback}
    />
  </>
));

export {
  animations,
  CircleX,
  CircleX as CircleXIcon,
  type CircleXProps,
  type CircleXProps as CircleXIconProps,
};
