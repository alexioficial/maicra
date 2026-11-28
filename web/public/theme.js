// Apply the theme before the page paints. This stays external to respect the panel's CSP.
(() => {
  let saved = null;
  try {
    saved = localStorage.getItem('maicra.theme');
  } catch {
    // The system preference still works when browser storage is unavailable.
  }
  const theme = saved === 'light' || saved === 'dark'
    ? saved
    : window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#090a08' : '#f1f2ec');
})();
