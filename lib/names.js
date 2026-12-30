const SUFFIX = /^(jr|junior|sr|senior|ii|iii|iv)\.?$/i;
const norm = (s) => s.normalize('NFD').replace(/[^\p{L}]/gu, '').toLowerCase();

// "V-A-S-Q-U-E-Z" or "V, A, S..." becomes "Vasquez"; "O'Brien" and "De La Cruz" are left alone.
function tidySpelling(spelled) {
  let s = String(spelled ?? '').trim();
  if (/^\p{L}([\s,.-]+\p{L})+\.?$/u.test(s)) s = s.replace(/[\s,.-]/g, '');
  if (!/^\p{L}[\p{L}' -]{1,40}$/u.test(s)) return '';
  if (s === s.toUpperCase() || s === s.toLowerCase()) {
    s = s.toLowerCase().replace(/(^|[' -])\p{L}/gu, (m) => m.toUpperCase());
  }
  return s;
}

/** Swap a misheard last name for the one the caller spelled: ("Nick Pocos Jr.", "Vasquez") => "Nick Vasquez Jr." */
export function withSpelledLastName(name, spelled) {
  const full = String(name).trim();
  let last = tidySpelling(spelled);
  if (!last) return full;

  const words = full.split(/\s+/);
  const suffix = words.length > 1 && SUFFIX.test(words.at(-1)) ? words.pop() : '';
  if (words.some((_, i) => norm(words.slice(i).join('')) === norm(last))) return full;

  const [first] = words;
  const lastWords = last.split(' ');
  if (lastWords.length > 1 && norm(lastWords[0]) === norm(first)) last = lastWords.slice(1).join(' ');
  return [first, last, suffix].filter(Boolean).join(' ');
}
