'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { rockMessage } from './glyph-motion';

type MessageCircleProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    path: rockMessage(),
  } satisfies Record<string, Variants>,
} as const;

const MessageCircle = createPathIcon('MessageCircle', animations, {
  path: 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z',
});

export {
  animations,
  MessageCircle,
  MessageCircle as MessageCircleIcon,
  type MessageCircleProps,
  type MessageCircleProps as MessageCircleIconProps,
};
