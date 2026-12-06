'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createPanelIcon } from './panel';

const { Icon: PanelLeftClose, animations } = createPanelIcon('PanelLeftClose', {
  dividerX: 9, travel: -2, arrowPath: 'm16 15-3-3 3-3',
});
type PanelLeftCloseProps = IconProps<keyof typeof animations>;

export {
  animations,
  PanelLeftClose,
  PanelLeftClose as PanelLeftCloseIcon,
  type PanelLeftCloseProps,
  type PanelLeftCloseProps as PanelLeftCloseIconProps,
};
