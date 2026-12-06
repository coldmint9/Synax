'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { rockMessage } from './glyph-motion';

type MessageCircleQuestionProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: rockMessage(),
    path1: {},
    path2: {
      initial: {
        y: 0,
      },
      animate: {
        y: [0, 1, -0.25, 0],
        transition: {
          ease: 'easeInOut',
          duration: 0.8,
          times: [0, 0.4, 0.7, 1],
        },
      },
    },
    path3: {},
  } satisfies Record<string, Variants>,
} as const;

const MessageCircleQuestion = createAnimatedIcon('MessageCircleQuestion', animations, (variants, playback) => (
  <motion.g variants={variants.group} {...playback}>
    <motion.path
      d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"
      variants={variants.path1}
      {...playback}
    />
    <motion.path
      d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"
      variants={variants.path2}
      {...playback}
    />
    <motion.path
      d="M12 17h.01"
      variants={variants.path3}
      {...playback}
    />
  </motion.g>
));

export {
  animations,
  MessageCircleQuestion,
  MessageCircleQuestion as MessageCircleQuestionIcon,
  type MessageCircleQuestionProps,
  type MessageCircleQuestionProps as MessageCircleQuestionIconProps,
};
