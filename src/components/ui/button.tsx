import * as React from "react";
import { cn } from "@/lib/utils";

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "default" | "secondary" | "outline" | "ghost" | "danger";
  size?: "sm" | "md" | "lg" | "icon";
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "default", size = "md", ...props }, ref) => {
    const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
      default:
        "bg-sky-500 text-slate-950 hover:bg-sky-400 font-semibold shadow-sm",
      secondary:
        "bg-[#151b24] text-slate-100 hover:bg-[#1c2430] border border-[#243042]",
      outline:
        "border border-[#243042] bg-transparent text-slate-200 hover:bg-[#151b24]",
      ghost: "bg-transparent text-slate-300 hover:bg-[#151b24] hover:text-white",
      danger:
        "bg-rose-500/15 text-rose-400 border border-rose-500/30 hover:bg-rose-500/25",
    };

    const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
      sm: "h-8 px-2.5 text-xs rounded-md",
      md: "h-9 px-3.5 text-sm rounded-md",
      lg: "h-10 px-4 text-sm rounded-md",
      icon: "h-8 w-8 rounded-md flex items-center justify-center",
    };

    return (
      <button
        ref={ref}
        className={cn(
          "inline-flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400 disabled:pointer-events-none disabled:opacity-50 cursor-pointer",
          variants[variant],
          sizes[size],
          className
        )}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";
