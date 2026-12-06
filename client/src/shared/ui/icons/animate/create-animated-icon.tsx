'use client';

import type { ReactNode } from 'react';
import { motion, type LegacyAnimationControls, type Variants } from 'motion/react';
import {
  getVariants,
  useAnimateIconContext,
  IconWrapper,
  type IconProps,
} from '@animate-ui/react/icons';

type IconVariants = Record<string, Variants>;
type IconAnimations = Record<string, IconVariants> & { default: IconVariants };
type IconPlayback = {
  initial: 'initial';
  animate: LegacyAnimationControls | undefined;
};

export function createAnimatedIcon<Animations extends IconAnimations>(
  name: string,
  animations: Animations,
  renderGlyph: (variants: IconVariants, playback: IconPlayback) => ReactNode,
  rootAnimation?: 'controls' | 'group',
) {
  type Props = IconProps<Extract<keyof Animations, string>>;

  function IconComponent({ size, ...props }: Props) {
    const { controls } = useAnimateIconContext();
    const variants = getVariants(animations);
    const playback: IconPlayback = { initial: 'initial', animate: controls };
    return (
      <motion.svg
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        {...(rootAnimation === 'group' ? { variants: variants.group } : undefined)}
        {...(rootAnimation ? playback : undefined)}
        {...props}
      >
        {renderGlyph(variants, playback)}
      </motion.svg>
    );
  }

  function Icon(props: Props) {
    return <IconWrapper icon={IconComponent} {...props} />;
  }

  Object.defineProperty(Icon, 'name', { value: name });
  return Icon;
}

export function createPathIcon<Animations extends IconAnimations>(
  name: string,
  animations: Animations,
  paths: Partial<Record<Extract<keyof Animations['default'], string>, string>>,
  rootAnimation?: 'controls' | 'group',
) {
  const strokes = Object.entries<string | undefined>(paths);
  return createAnimatedIcon(name, animations, (variants, playback) => (
    <>
      {strokes.map(([variant, d]) => (
        <motion.path key={variant} d={d} variants={variants[variant]} {...playback} />
      ))}
    </>
  ), rootAnimation);
}
