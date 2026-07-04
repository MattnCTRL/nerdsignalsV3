/**
 * ConfigUI Primitives
 * Local dark-styled building blocks for the Configuration page.
 *
 * The shared common/Card, common/Button, and common/Badge components rely on
 * Tailwind `dark:` variants, but the app's dark-mode class defaults OFF, so
 * they render light (white cards, pale buttons) on the dark V3 surfaces.
 * These primitives hard-code the dark V3 language instead, matching the
 * navy glass styling used across the rest of the Configuration page.
 */

import { ReactNode, ButtonHTMLAttributes } from 'react';
import clsx from 'clsx';

// ============================================================================
// ConfigCard — navy glass card with blue border
// ============================================================================

interface ConfigCardProps {
  children: ReactNode;
  title?: string;
  subtitle?: string;
  className?: string;
}

export function ConfigCard({ children, title, subtitle, className }: ConfigCardProps) {
  return (
    <div
      className={clsx(
        'rounded-xl bg-gray-900/60 backdrop-blur-xl border border-blue-500/30 shadow-[0_0_20px_rgba(59,130,246,0.1)] overflow-hidden',
        className
      )}
    >
      {(title || subtitle) && (
        <div className="px-4 py-3 border-b border-blue-500/20 bg-gray-900/40">
          {title && (
            <h3 className="text-sm font-bold text-gray-100 uppercase tracking-wide">{title}</h3>
          )}
          {subtitle && <p className="text-xs text-gray-400 mt-0.5">{subtitle}</p>}
        </div>
      )}
      <div className="p-4">{children}</div>
    </div>
  );
}

// ============================================================================
// ConfigButton — V3 outlined glow buttons (amber/red for destructive actions)
// ============================================================================

interface ConfigButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode;
  variant?: 'primary' | 'secondary' | 'success' | 'danger' | 'warning';
  size?: 'sm' | 'md' | 'lg';
  fullWidth?: boolean;
}

export function ConfigButton({
  children,
  variant = 'primary',
  size = 'md',
  fullWidth = false,
  disabled,
  className,
  ...props
}: ConfigButtonProps) {
  const variantClasses = {
    primary:
      'bg-blue-500/20 border border-blue-500/50 text-blue-400 hover:bg-blue-500/30 focus:ring-blue-500/60',
    secondary:
      'bg-gray-500/20 border border-gray-500/50 text-gray-300 hover:bg-gray-500/30 focus:ring-gray-400/60',
    success:
      'bg-green-500/20 border border-green-500/50 text-green-400 hover:bg-green-500/30 focus:ring-green-500/60',
    danger:
      'bg-red-500/20 border border-red-500/50 text-red-400 hover:bg-red-500/30 focus:ring-red-500/60 shadow-[0_0_15px_rgba(239,68,68,0.15)]',
    warning:
      'bg-amber-500/20 border border-amber-500/50 text-amber-400 hover:bg-amber-500/30 focus:ring-amber-500/60 shadow-[0_0_15px_rgba(245,158,11,0.15)]',
  };

  const sizeClasses = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-sm',
    lg: 'px-6 py-3 text-base',
  };

  return (
    <button
      className={clsx(
        'inline-flex items-center justify-center font-semibold rounded-lg transition-all',
        'focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-gray-900',
        'disabled:opacity-50 disabled:cursor-not-allowed',
        variantClasses[variant],
        sizeClasses[size],
        fullWidth && 'w-full',
        className
      )}
      disabled={disabled}
      {...props}
    >
      {children}
    </button>
  );
}

// ============================================================================
// ConfigBadge — dark status pills
// ============================================================================

interface ConfigBadgeProps {
  children: ReactNode;
  variant?: 'default' | 'success' | 'warning' | 'danger' | 'info';
  className?: string;
}

export function ConfigBadge({ children, variant = 'default', className }: ConfigBadgeProps) {
  const variantClasses = {
    default: 'bg-gray-500/20 border-gray-500/50 text-gray-300',
    success: 'bg-green-500/20 border-green-500/50 text-green-400',
    warning: 'bg-amber-500/20 border-amber-500/50 text-amber-400',
    danger: 'bg-red-500/20 border-red-500/50 text-red-400',
    info: 'bg-blue-500/20 border-blue-500/50 text-blue-400',
  };

  return (
    <span
      className={clsx(
        'inline-flex items-center px-2.5 py-0.5 rounded-lg border text-xs font-bold',
        variantClasses[variant],
        className
      )}
    >
      {children}
    </span>
  );
}

// ============================================================================
// ConfigLoading — dark spinner matching the editor's loading state
// ============================================================================

export function ConfigLoading({ text = 'Loading...' }: { text?: string }) {
  return (
    <div className="flex items-center justify-center py-8">
      <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
      <span className="ml-3 text-sm text-blue-400 font-semibold">{text}</span>
    </div>
  );
}
