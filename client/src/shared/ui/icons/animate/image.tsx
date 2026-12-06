'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { drawStroke } from './glyph-motion';

type ImageProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    frame: {},
    sun: drawStroke(0.4, 0.05),
    mountain: drawStroke(0.5, 0.3),
  } satisfies Record<string, Variants>,
} as const;

const Image = createAnimatedIcon('Image', animations, (variants, playback) => (
  <>
    <motion.rect
      width="18"
      height="18"
      x="3"
      y="3"
      rx="2"
      ry="2"
      variants={variants.frame}
      {...playback}
    />
    <motion.circle
      cx="9"
      cy="9"
      r="2"
      variants={variants.sun}
      {...playback}
    />
    <motion.path
      d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"
      variants={variants.mountain}
      {...playback}
    />
  </>
));

export {
  animations,
  Image,
  Image as ImageIcon,
  type ImageProps,
  type ImageProps as ImageIconProps,
};
