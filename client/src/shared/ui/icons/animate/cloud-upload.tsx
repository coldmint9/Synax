'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { shiftArrow } from './glyph-motion';

type CloudUploadProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    group: shiftArrow(-2),
    path1: {},
    path2: {},
    path3: {},
  } satisfies Record<string, Variants>,
  'default-loop': {
    group: {
      initial: {
        y: 0,
      },
      animate: {
        y: [0, -2, 0],
        transition: { duration: 0.6, ease: 'easeInOut' },
      },
    },
    path1: {},
    path2: {},
    path3: {},
  } satisfies Record<string, Variants>,
} as const;

const CloudUpload = createAnimatedIcon('CloudUpload', animations, (variants, playback) => (
  <>
    <motion.g variants={variants.group} {...playback}>
      <motion.path
        d="M12 13v8"
        variants={variants.path1}
        {...playback}
      />
      <motion.path
        d="m8 17 4-4 4 4"
        variants={variants.path2}
        {...playback}
      />
    </motion.g>
    <motion.path
      d="M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242"
      variants={variants.path3}
      {...playback}
    />
  </>
));

export {
  animations,
  CloudUpload,
  CloudUpload as CloudUploadIcon,
  type CloudUploadProps,
  type CloudUploadProps as CloudUploadIconProps,
};
