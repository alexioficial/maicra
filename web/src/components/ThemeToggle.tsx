import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../state/Theme';

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className="btn btn-dark btn-sm theme-toggle"
      role="switch"
      aria-label="Dark mode"
      aria-checked={dark}
      title={`Switch to ${dark ? 'light' : 'dark'} mode`}
      onClick={toggleTheme}
    >
      {dark ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}
      {dark ? 'Dark' : 'Light'}
    </button>
  );
}
