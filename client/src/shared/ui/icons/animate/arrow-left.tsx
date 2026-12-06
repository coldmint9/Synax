'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createArrowIcon } from './directional';

const { Icon: ArrowLeft, animations } = createArrowIcon(
  'ArrowLeft',
  'left',
  { normal: 'M19 12H5', pointing: 'M19 12H10' },
  { normal: 'm12 19-7-7 7-7', pointing: 'm15.5 19-7-7 7-7' },
);
type ArrowLeftProps = IconProps<keyof typeof animations>;

export {
  animations,
  ArrowLeft,
  ArrowLeft as ArrowLeftIcon,
  type ArrowLeftProps,
  type ArrowLeftProps as ArrowLeftIconProps,
};
