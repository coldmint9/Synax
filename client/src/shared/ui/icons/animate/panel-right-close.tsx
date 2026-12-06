'use client';

import type { IconProps } from '@animate-ui/react/icons';
import { createPanelIcon } from './panel';

const { Icon: PanelRightClose, animations } = createPanelIcon('PanelRightClose', {
  dividerX: 15, travel: 2, arrowPath: 'm8 9 3 3-3 3', arrowDamping: 20,
});
type PanelRightCloseProps = IconProps<keyof typeof animations>;

export {
  animations,
  PanelRightClose,
  PanelRightClose as PanelRightCloseIcon,
  type PanelRightCloseProps,
  type PanelRightCloseProps as PanelRightCloseIconProps,
};
