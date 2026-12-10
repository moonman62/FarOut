// Blocking head script: apply the saved theme before first paint.
// Default is day; only the literal "night" switches.
(() => {
  const KEY = "farout.theme";
  let theme = "day";
  try {
    if (localStorage.getItem(KEY) === "night") theme = "night";
  } catch {
    // Storage can be blocked; day remains the safe default.
  }
  document.documentElement.dataset.theme = theme;
})();
