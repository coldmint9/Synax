'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createArrowIcon } from './directional';

const { Icon: ArrowRight, animations } = createArrowIcon(
  'ArrowRight',
  'right',
  { normal: 'M5 12h14', pointing: 'M5 12h10' },
  { normal: 'm12 5 7 7-7 7', pointing: 'm8 5 7 7-7 7' },
);
type ArrowRightProps = IconProps<keyof typeof animations>;

export {
  animations,
  ArrowRight,
  ArrowRight as ArrowRightIcon,
  type ArrowRightProps,
  type ArrowRightProps as ArrowRightIconProps,
};
