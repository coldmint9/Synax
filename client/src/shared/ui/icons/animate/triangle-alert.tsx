'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { blinkMark } from './glyph-motion';

type TriangleAlertProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    mark: {
      initial: { y: 0 },
      animate: {
        y: [0, -2, 0, -0.8, 0],
        transition: {
          duration: 0.6,
          ease: 'easeInOut',
          times: [0, 0.3, 0.55, 0.75, 1],
        },
      },
    },
  } satisfies Record<string, Variants>,
  blink: {
    mark: blinkMark(),
  } satisfies Record<string, Variants>,
} as const;

const TriangleAlert = createAnimatedIcon('TriangleAlert', animations, (variants, playback) => (
  <>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
    <motion.g variants={variants.mark} {...playback}>
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </motion.g>
  </>
));

export {
  animations,
  TriangleAlert,
  TriangleAlert as TriangleAlertIcon,
  type TriangleAlertProps,
  type TriangleAlertProps as TriangleAlertIconProps,
};
