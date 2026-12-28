import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";

export type ButtonVariant = "primary" | "secondary" | "danger" | "gold";
export type ButtonSize = "menu" | "compact";

function buildButtonClass(
  variant: ButtonVariant,
  size: ButtonSize,
  fullWidth: boolean,
  className: string,
) {
  return [
    "btn",
    variant === "secondary" ? "btn-secondary" : "",
    variant === "danger" ? "btn-danger" : "",
    variant === "gold" ? "btn-gold" : "",
    size === "compact" ? "btn-compact" : "",
    fullWidth ? "btn-full" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
}

export interface ButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  label?: string;
  children?: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

function renderButtonContent(children: ReactNode, label?: string) {
  if (children === undefined || children === null) {
    return <span className="btn-label">{label}</span>;
  }
  if (typeof children === "string" || typeof children === "number") {
    return <span className="btn-label">{children}</span>;
  }
  return children;
}

export function Button({
  label,
  children,
  variant = "primary",
  size = "menu",
  fullWidth = false,
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={buildButtonClass(variant, size, fullWidth, className)}
    >
      <span className="btn-shine" aria-hidden="true" />
      {renderButtonContent(children, label)}
    </button>
  );
}

export interface ButtonLinkProps extends Omit<LinkProps, "children"> {
  label?: string;
  children?: ReactNode;
  variant?: ButtonVariant;
  size?: ButtonSize;
  fullWidth?: boolean;
}

export function ButtonLink({
  label,
  children,
  variant = "primary",
  size = "menu",
  fullWidth = false,
  className = "",
  ...props
}: ButtonLinkProps) {
  return (
    <Link
      {...props}
      className={buildButtonClass(variant, size, fullWidth, className)}
    >
      <span className="btn-shine" aria-hidden="true" />
      {renderButtonContent(children, label)}
    </Link>
  );
}
