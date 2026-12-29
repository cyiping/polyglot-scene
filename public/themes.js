// Run synchronously in <head>, before the browser paints the page.
const uiPreferences = {
  read(key) {
    try { return localStorage.getItem(key); }
    catch { return null; }
  },
  write(key, value) {
    try { localStorage.setItem(key, value); }
    catch { /* Storage may be disabled or full. Keep the live UI usable. */ }
  },
};

(() => {
  const themes = ['earth', 'pink', 'blue'];
  const saved = uiPreferences.read('ui_theme');
  const root = document.documentElement;
  root.dataset.theme = themes.includes(saved) ? saved : 'earth';
  if (saved !== null && saved !== root.dataset.theme) {
    uiPreferences.write('ui_theme', root.dataset.theme);
  }

  // The parser calls this at the end of the header, even if the body is still streaming.
  uiPreferences.bindThemePicker = header => {
    const picker = header.querySelector('.theme-picker');
    for (const radio of picker.querySelectorAll('input')) {
      radio.checked = radio.value === root.dataset.theme;
      radio.addEventListener('change', () => {
        if (!radio.checked || !themes.includes(radio.value)) return;
        root.dataset.theme = radio.value;
        uiPreferences.write('ui_theme', radio.value);
      });
    }
    header.hidden = false;
  };
})();
