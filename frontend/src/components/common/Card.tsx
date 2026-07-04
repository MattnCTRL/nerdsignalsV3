/**
 * Card Component
 * Reusable card container
 */

import { ReactNode } from 'react';
import clsx from 'clsx';

interface CardProps {
  children: ReactNode;
  title?: string | ReactNode;
  subtitle?: string;
  className?: string;
  padding?: 'none' | 'xs' | 'sm' | 'md' | 'lg';
  hover?: boolean;
}

export function Card({
  children,
  title,
  subtitle,
  className,
  padding = 'md',
  hover = false,
}: CardProps) {
  const paddingClasses = {
    none: '',
    xs: 'p-2',
    sm: 'p-3',
    md: 'p-4',
    lg: 'p-6',
  };

  return (
    <div
      className={clsx(
        'bg-white dark:bg-gray-800/90 rounded-lg border border-gray-200 dark:border-gray-700/50 shadow-sm',
        hover && 'transition-shadow hover:shadow-md',
        className
      )}
    >
      {(title || subtitle) && (
        <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-700/50 bg-gray-50/50 dark:bg-gray-900/30">
          {title && (
            <h3 className="text-sm font-bold text-gray-900 dark:text-gray-100 uppercase tracking-wide">
              {typeof title === 'string' ? title : <span className="normal-case">{title}</span>}
            </h3>
          )}
          {subtitle && <p className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">{subtitle}</p>}
        </div>
      )}
      <div className={paddingClasses[padding]}>{children}</div>
    </div>
  );
}
