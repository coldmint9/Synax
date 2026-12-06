import clsx from "clsx";
import { motion } from "motion/react";
import type { SVGProps } from "react";
import { useShouldReduceMotion } from "../../design/animateMotion";

export interface LoadingIconProps extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  
  size?: number;
  
  label?: string;
}







export function LoadingIcon({
  size = 16,
  label,
  className,
  "aria-label": ariaLabel,
  ...props
}: LoadingIconProps) {
  const reduce = useShouldReduceMotion();
  const name = label ?? ariaLabel;
  return (
    <svg
      {...props}
      data-loading-icon=""
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      role={name ? "status" : undefined}
      aria-label={name}
      aria-hidden={name ? undefined : true}
      className={clsx("shrink-0", className)}
    >
      <motion.g
        style={{ transformOrigin: "12px 12px" }}
        animate={reduce ? { opacity: [1, 0.4, 1] } : { rotate: 360 }}
        transition={
          reduce
            ? { duration: 1.4, repeat: Infinity, ease: "easeInOut" }
            : { duration: 0.9, repeat: Infinity, ease: "linear" }
        }
      >
        <circle cx="12" cy="12" r="9" opacity="0.22" />
        <path d="M21 12a9 9 0 0 0-9-9" />
      </motion.g>
    </svg>
  );
}
