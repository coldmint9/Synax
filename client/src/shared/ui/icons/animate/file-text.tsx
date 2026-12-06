'use client';

import type { Variants } from 'motion/react';
import type { IconProps } from '@animate-ui/react/icons';
import { createPathIcon } from './create-animated-icon';
import { drawStroke } from './glyph-motion';

type FileTextProps = IconProps<keyof typeof animations>;

const animations = {
  default: {
    sheet: {},
    fold: {},
    line1: drawStroke(0.35, 0.05),
    line2: drawStroke(0.35, 0.25),
    line3: drawStroke(0.35, 0.45),
  } satisfies Record<string, Variants>,
} as const;

const FileText = createPathIcon('FileText', animations, {
  sheet: 'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z',
  fold: 'M14 2v5a1 1 0 0 0 1 1h5',
  line1: 'M8 9h2',
  line2: 'M8 13h8',
  line3: 'M8 17h8',
});

export {
  animations,
  FileText,
  FileText as FileTextIcon,
  type FileTextProps,
  type FileTextProps as FileTextIconProps,
};
