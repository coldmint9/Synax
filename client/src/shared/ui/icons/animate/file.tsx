'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';

type FileProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    sheet: {
      initial: {
        d: 'M6 22a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2h8a2.4 2.4 0 0 1 1.704 .706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1 -2 2z',
      },
      animate: {
        d: [
          'M6 22a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2h8a2.4 2.4 0 0 1 1.704 .706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1 -2 2z',
          'M6 22a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2h8a240 240 0 0 1 2.4 0l1.6 0A2.4 2.4 0 0 1 20 4v16a2 2 0 0 1 -2 2z',
          'M6 22a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2h8a240 240 0 0 1 2.4 0l1.6 0A2.4 2.4 0 0 1 20 4v16a2 2 0 0 1 -2 2z',
          'M6 22a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2h8a2.4 2.4 0 0 1 1.704 .706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1 -2 2z',
        ],
        transition: {
          duration: 1.8,
          times: [0, 0.25, 0.75, 1],
          ease: 'easeInOut',
        },
      },
    },
    fold: {
      initial: { pathLength: 1, opacity: 1 },
      animate: {
        pathLength: [1, 0, 0, 1],
        opacity: [1, 0, 0, 1],
        transition: {
          duration: 1.8,
          times: [0, 0.25, 0.75, 1],
          ease: 'easeInOut',
        },
      },
    },
    line1: {
      initial: { pathLength: 0, opacity: 0 },
      animate: {
        pathLength: [0, 0, 1, 1, 0],
        opacity: [0, 0, 1, 1, 0],
        transition: {
          duration: 1.8,
          times: [0, 0.3, 0.45, 0.7, 0.78],
          ease: 'easeOut',
        },
      },
    },
    line2: {
      initial: { pathLength: 0, opacity: 0 },
      animate: {
        pathLength: [0, 0, 1, 1, 0],
        opacity: [0, 0, 1, 1, 0],
        transition: {
          duration: 1.8,
          times: [0, 0.45, 0.6, 0.7, 0.78],
          ease: 'easeOut',
        },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

const File = createPathIcon('File', animations, {
  sheet: 'M6 22a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2h8a2.4 2.4 0 0 1 1.704 .706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1 -2 2z',
  fold: 'M14 2v5a1 1 0 0 0 1 1h5',
  line1: 'M8 11h8',
  line2: 'M8 15h8',
});

export {
  animations,
  File,
  File as FileIcon,
  type FileProps,
  type FileProps as FileIconProps,
};
