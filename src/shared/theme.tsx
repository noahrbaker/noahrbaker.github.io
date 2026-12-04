import { useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';
const KEY = 'epi.theme';

function stored(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch { return null; }
}
const systemTheme = (): Theme =>
  typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

/** Apply a saved choice before the first render, so the page does not flash the other theme. */
export function applyStoredTheme() {
  const t = stored();
  if (t) document.documentElement.dataset.theme = t;
}

/** Light/dark switch shared by every page. Follows the system setting until the viewer picks one. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(() => stored() ?? systemTheme());
  useEffect(() => {
    if (stored()) return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const on = () => { if (!stored()) setTheme(mq.matches ? 'dark' : 'light'); };
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  const choose = (t: Theme) => {
    setTheme(t);
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem(KEY, t); } catch { /* storage unavailable */ }
  };
  return (
    <div className="seg theme-toggle" role="group" aria-label="Color theme">
      <button aria-pressed={theme === 'light'} onClick={() => choose('light')}>Light</button>
      <button aria-pressed={theme === 'dark'} onClick={() => choose('dark')}>Dark</button>
    </div>
  );
}
