'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { blinkMark } from './glyph-motion';

type CircleAlertProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    outline: {},
    mark: blinkMark(),
  } satisfies Record<string, Variants>,
} as const;

const CircleAlert = createAnimatedIcon('CircleAlert', animations, (variants, playback) => (
  <>
    <motion.circle
      cx="12"
      cy="12"
      r="10"
      variants={variants.outline}
      {...playback}
    />
    <motion.line
      x1="12"
      x2="12"
      y1="8"
      y2="12"
      variants={variants.mark}
      {...playback}
    />
    <motion.line
      x1="12"
      x2="12.01"
      y1="16"
      y2="16"
      variants={variants.mark}
      {...playback}
    />
  </>
));

export {
  animations,
  CircleAlert,
  CircleAlert as CircleAlertIcon,
  type CircleAlertProps,
  type CircleAlertProps as CircleAlertIconProps,
};
