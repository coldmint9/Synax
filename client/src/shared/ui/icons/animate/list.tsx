'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { revealListStroke } from './glyph-motion';

type ListProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    rect: {},
    path1: revealListStroke(),
    path2: revealListStroke(0.2),
    path3: revealListStroke(0.4),
    path4: revealListStroke(0.6),
    path5: revealListStroke(0.8),
    path6: revealListStroke(1),
  } satisfies Record<string, Variants>,
} as const;

const List = createPathIcon('List', animations, {
  path1: 'M3 5h.01',
  path2: 'M8 5h13',
  path3: 'M3 12h.01',
  path4: 'M8 12h13',
  path5: 'M3 19h.01',
  path6: 'M8 19h13',
});

export {
  animations,
  List,
  List as ListIcon,
  type ListProps,
  type ListProps as ListIconProps,
};
