'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';

type TagProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: {
      initial: { rotate: 0, transformOrigin: '27.5% 27.5%' },
      animate: {
        rotate: [0, 8, -6, 3, 0],
        transformOrigin: '27.5% 27.5%',
        transition: { duration: 0.8, ease: 'easeInOut' },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const Tag = createAnimatedIcon('Tag', animations, (variants, playback) => (
  <motion.g variants={variants.group} {...playback}>
    <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
    <circle cx={7.5} cy={7.5} r={0.5} />
  </motion.g>
));

export {
  animations,
  Tag,
  Tag as TagIcon,
  type TagProps,
  type TagProps as TagIconProps,
};
