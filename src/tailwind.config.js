// Tailwind settings used by build.mjs.
// `content` lists the files scanned for class names; only those classes are compiled.
module.exports = {
  darkMode: 'class',   // dark mode is toggled by the "dark" class on <html>
  content: ['./index.html', './js/**/*.js'],
  // Prevent JS guards (`if (!btn)`, `if (!modal)`, `if (!card)`, `if (!panel)`) from emitting unused `.!*` component CSS.
  blocklist: ['!btn', '!modal', '!card', '!panel'],
  theme: { extend: require('./theme.js') },   // palette and type: see theme.js
  plugins: []
};
