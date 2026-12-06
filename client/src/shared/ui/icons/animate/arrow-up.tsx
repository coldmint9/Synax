'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createArrowIcon } from './directional';

const { Icon: ArrowUp, animations } = createArrowIcon(
  'ArrowUp',
  'up',
  { normal: 'M12 19V5', pointing: 'M12 19V10' },
  { normal: 'm5 12 7-7 7 7', pointing: 'm5 16 7-7 7 7' },
);
type ArrowUpProps = IconProps<keyof typeof animations>;

export {
  animations,
  ArrowUp,
  ArrowUp as ArrowUpIcon,
  type ArrowUpProps,
  type ArrowUpProps as ArrowUpIconProps,
};
