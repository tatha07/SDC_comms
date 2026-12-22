import { useTheme } from '../theme';
import { Icons } from './icons';

/**
 * Pill-shaped light/dark switch: sun (light) sits on the left of the track,
 * moon (dark) on the right; the solid knob slides across and covers the icon
 * of the inactive mode, so the visible icon always shows the current theme.
 */
export default function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';

  return (
    <button
      type="button"
      className="theme-toggle"
      role="switch"
      aria-checked={dark}
      aria-label="Toggle dark mode"
      title="Toggle dark / light"
      data-on={dark ? 'true' : 'false'}
      onClick={toggle}
    >
      <span className="theme-toggle-track">
        <span className="theme-toggle-icon sun"><Icons.sun /></span>
        <span className="theme-toggle-icon moon"><Icons.moon /></span>
        <span className="theme-toggle-knob" />
      </span>
    </button>
  );
}
