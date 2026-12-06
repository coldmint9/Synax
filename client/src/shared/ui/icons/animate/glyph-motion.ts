import type { Variants } from 'motion/react';

export function revealListStroke(delay?: number) {
  return {
    initial: {
      pathLength: 1,
      opacity: 1,
      scale: 1,
    },
    animate: {
      pathLength: [0, 1],
      opacity: [0, 1],
      scale: [1.1, 1],
      transition: {
        duration: 0.4,
        ease: 'easeInOut',
        ...(delay === undefined ? {} : { delay }),
      },
    },
  } satisfies Variants;
}

export function blinkEye() {
  return {
    initial: {
      scaleY: 1,
    },
    animate: {
      scaleY: [1, 0.5, 1],
      transition: {
        ease: 'easeInOut',
        duration: 0.6,
      },
    },
  } satisfies Variants;
}

export function moveEyes() {
  return {
    initial: {
      x: 0,
      y: 0,
    },
    animate: {
      x: [0, -1.5, 1.5, 0],
      y: [0, 1.5, 1.5, 0],
      transition: {
        ease: 'easeInOut',
        duration: 1.3,
      },
    },
  } satisfies Variants;
}

export function rockMessage() {
  return {
    initial: {
      rotate: 0,
    },
    animate: {
      transformOrigin: 'bottom left',
      rotate: [0, 8, -8, 2, 0],
      transition: {
        ease: 'easeInOut',
        duration: 0.8,
        times: [0, 0.4, 0.6, 0.8, 1],
      },
    },
  } satisfies Variants;
}

export function slideVertically(distance: number) {
  return {
    initial: {
      y: 0,
    },
    animate: {
      y: distance,
      transition: {
        duration: 0.3,
        ease: 'easeInOut',
      },
    },
  } satisfies Variants;
}

export function returnVertically(distance: number) {
  return {
    initial: {
      y: 0,
    },
    animate: {
      y: [0, distance, 0],
      transition: {
        duration: 0.6,
        ease: 'easeInOut',
      },
    },
  } satisfies Variants;
}

export function springRotation(angle: number, stiffness: number, damping: number) {
  return {
    initial: {
      rotate: 0,
      transition: { type: 'spring', stiffness, damping },
    },
    animate: {
      rotate: angle,
      transition: { type: 'spring', stiffness, damping },
    },
  } satisfies Variants;
}

export function drawCheck() {
  return {
    initial: {
      pathLength: 1,
      opacity: 1,
      scale: 1,
    },
    animate: {
      pathLength: [0, 1],
      opacity: [0, 1],
      scale: [1, 1.1, 1],
      transition: {
        duration: 0.6,
        ease: 'easeInOut',
      },
    },
  } satisfies Variants;
}

export function showCheck() {
  return {
    initial: {
      pathLength: 0,
      opacity: 0,
      scale: 0,
    },
    animate: {
      pathLength: 1,
      opacity: 1,
      scale: [1.1, 1],
      transition: {
        duration: 0.6,
        ease: 'easeInOut',
      },
    },
  } satisfies Variants;
}

export function drawStroke(duration: number, delay: number) {
  return {
    initial: { pathLength: 1, opacity: 1 },
    animate: {
      pathLength: [0, 1],
      opacity: [0, 1],
      transition: { duration, delay, ease: 'easeOut' },
    },
  } satisfies Variants;
}

export function rotatePastTarget(overshoot: number, target: number, duration: number) {
  return {
    initial: {
      rotate: 0,
    },
    animate: {
      rotate: [0, overshoot, target],
      transition: {
        duration,
        ease: 'easeInOut',
      },
    },
  } satisfies Variants;
}

export function blinkMark() {
  return {
    initial: { opacity: 1 },
    animate: {
      opacity: [1, 0.15, 1, 0.15, 1],
      transition: {
        duration: 1.1,
        times: [0, 0.2, 0.45, 0.7, 1],
        ease: 'easeInOut',
      },
    },
  } satisfies Variants;
}

export function quarterTurn(delay?: number) {
  const timing = () => ({
    ease: 'easeInOut' as const,
    duration: 0.4,
    ...(delay === undefined ? {} : { delay }),
  });
  return {
    initial: {
      rotate: 0,
      transition: timing(),
    },
    animate: {
      rotate: 90,
      transition: timing(),
    },
  } satisfies Variants;
}

export function shiftArrow(distance: number) {
  return {
    initial: {
      y: 0,
      transition: { duration: 0.3, ease: 'easeInOut' },
    },
    animate: {
      y: distance,
      transition: { duration: 0.3, ease: 'easeInOut' },
    },
  } satisfies Variants;
}
