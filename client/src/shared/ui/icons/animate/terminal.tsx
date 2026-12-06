'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';

type TerminalProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path1: {
      initial: {
        opacity: 1,
      },
      animate: {
        opacity: [1, 0, 1, 0, 1],
        transition: {
          duration: 1.5,
          ease: 'easeInOut',
        },
      },
    },
    path2: {},
  } satisfies Record<string, Variants>,
} as const;

const Terminal = createPathIcon('Terminal', animations, {
  path1: 'M12 19h8',
  path2: 'm4 17 6-6-6-6',
});

export {
  animations,
  Terminal,
  Terminal as TerminalIcon,
  type TerminalProps,
  type TerminalProps as TerminalIconProps,
};
