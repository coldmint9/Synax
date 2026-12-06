'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { rockMessage } from './glyph-motion';

type MessageSquareProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path: rockMessage(),
  } satisfies Record<string, Variants>,
} as const;

const MessageSquare = createPathIcon('MessageSquare', animations, {
  path: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
});

export {
  animations,
  MessageSquare,
  MessageSquare as MessageSquareIcon,
  type MessageSquareProps,
  type MessageSquareProps as MessageSquareIconProps,
};
