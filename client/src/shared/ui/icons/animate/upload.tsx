'use client';

import { motion, type Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createAnimatedIcon } from './create-animated-icon';
import { shiftArrow } from './glyph-motion';

type UploadProps = IconProps<keyof typeof animations>;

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
        transition: { duration: 0.6, ease: 'easeInOut' },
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

const Upload = createAnimatedIcon('Upload', animations, (variants, playback) => (
  <>
    <motion.g variants={variants.group} {...playback}>
      <motion.path
        d="M12 3v12"
        variants={variants.path1}
        {...playback}
      />
      <motion.path
        d="m17 8-5-5-5 5"
        variants={variants.path2}
        {...playback}
      />
    </motion.g>
    <motion.path
      d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"
      variants={variants.path3}
      {...playback}
    />
  </>
));

export {
  animations,
  Upload,
  Upload as UploadIcon,
  type UploadProps,
  type UploadProps as UploadIconProps,
};
