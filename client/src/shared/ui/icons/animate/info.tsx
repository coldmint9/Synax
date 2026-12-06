'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { blinkMark } from './glyph-motion';

type InfoProps = IconProps<keyof typeof animations>;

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

const Info = createAnimatedIcon('Info', animations, (variants, playback) => (
  <>
    <circle cx={12} cy={12} r={10} />
    <motion.g variants={variants.mark} {...playback}>
      <path d="M12 8h.01" />
      <path d="M12 16v-4" />
    </motion.g>
  </>
));

export {
  animations,
  Info,
  Info as InfoIcon,
  type InfoProps,
  type InfoProps as InfoIconProps,
};
