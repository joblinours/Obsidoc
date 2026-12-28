/** Titre repéré dans une note rendue. */
export interface NoteHeading {
  id: string;
  /** Niveau d'origine dans la note (1 à 6). */
  level: number;
  /** Texte affiché, sans mise en forme Markdown. */
  text: string;
  /** Formes normalisées (brute et rendue) servant à retrouver le titre depuis un lien. */
  keys: Set<string>;
}

/**
 * Normalise un titre comme le fait Obsidian pour résoudre `[[note#titre]]` :
 * la ponctuation est ignorée, la casse et les espaces multiples aussi.
 */
export function headingKey(text: string): string {
  return text
    .replace(/[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\_]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Retire la mise en forme Markdown d'un titre brut pour obtenir le texte affiché. */
export function plainHeading(raw: string): string {
  return raw
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]*)\]\]/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2")
    .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+#+\s*$/, "")
    .trim();
}

export function headingKeys(raw: string | null, rendered: string): Set<string> {
  const keys = new Set([headingKey(rendered)]);
  if (raw) {
    keys.add(headingKey(raw));
    keys.add(headingKey(plainHeading(raw)));
  }
  keys.delete("");
  return keys;
}

/** Vrai si deux titres désignent la même chose, à la numérotation de tête près (« 3) Intro » = « Intro »). */
export function sameTitle(a: string, b: string): boolean {
  const strip = (s: string) => headingKey(s.replace(/^\s*\d+(?:\.\d+)*\s*[).:\-–—]?\s*/, ""));
  return headingKey(a) === headingKey(b) || (strip(a) !== "" && strip(a) === strip(b));
}

export function findHeading(headings: NoteHeading[], target: string, from = 0): number {
  const wanted = [headingKey(target), headingKey(plainHeading(target))].filter(Boolean);
  for (let i = from; i < headings.length; i++) {
    const heading = headings[i];
    if (heading && wanted.some(key => heading.keys.has(key))) return i;
  }
  return -1;
}
