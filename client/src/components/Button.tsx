import { ButtonHTMLAttributes, ReactNode } from 'react';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-soft';
  size?: 'sm' | 'md' | 'lg';
  block?: boolean;
  loading?: boolean;
  icon?: ReactNode;
}

export default function Button({
  variant = 'secondary', size = 'md', block, loading, icon, className, children, disabled, ...rest
}: ButtonProps) {
  return (
    <button
      className={`btn ${variant} ${size === 'sm' ? 'sm' : ''} ${size === 'lg' ? 'lg' : ''} ${block ? 'block' : ''} ${className ?? ''}`}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <span className="spinner" style={{ width: 14, height: 14, borderWidth: 2 }} /> : icon}
      {children}
    </button>
  );
}
