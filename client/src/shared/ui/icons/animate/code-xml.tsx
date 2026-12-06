'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';

type CodeXmlProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path1: {
      initial: { x: 0, transition: { duration: 0.3, ease: 'easeInOut' } },
      animate: {
        x: -1.5,
        transition: { duration: 0.3, ease: 'easeInOut' },
      },
    },
    path2: {
      initial: { x: 0, transition: { duration: 0.3, ease: 'easeInOut' } },
      animate: {
        x: 1.5,
        transition: { duration: 0.3, ease: 'easeInOut' },
      },
    },
    path3: {},
  } satisfies Record<string, Variants>,
} as const;

const CodeXml = createPathIcon('CodeXml', animations, {
  path1: 'm6 8-4 4 4 4',
  path2: 'm18 16 4-4-4-4',
  path3: 'm14.5 4-5 16',
});

export {
  animations,
  CodeXml,
  CodeXml as CodeXmlIcon,
  type CodeXmlProps,
  type CodeXmlProps as CodeXmlIconProps,
};
