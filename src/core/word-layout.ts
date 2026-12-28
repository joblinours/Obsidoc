/** Calculs de mise en page propres à Word, sans dépendance au DOM. */

/** Word limite les signets à 40 caractères, sans tiret. */
export function bookmarkName(id: string): string {
  return `od_${id.replace(/[^A-Za-z0-9]/g, "_")}`.slice(0, 40);
}

/**
 * Largeurs de colonnes, à la manière d'un navigateur : chaque colonne obtient au moins son mot le plus long,
 * puis l'espace restant est partagé selon la quantité de texte. `shrink` est la réduction de police à appliquer
 * quand même les minimums ne tiennent pas.
 */
export function columnWidths(columns: {word: number; line: number}[], available: number, charWidth: number, padding: number): {widths: number[]; shrink: number} {
  const min = columns.map(c => c.word * charWidth + padding);
  const natural = columns.map((c, i) => Math.max(min[i] ?? 0, c.line * charWidth + padding));
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const [minTotal, naturalTotal] = [sum(min), sum(natural)];

  if (naturalTotal <= available) {
    const scale = Math.max(1, (available * 0.45) / naturalTotal);
    return {widths: natural.map(w => Math.floor(w * scale)), shrink: 1};
  }
  if (minTotal >= available) {
    // Les marges des cellules ne rétrécissent pas avec le texte : seul l'espace restant se partage.
    const ratio = (available - columns.length * padding) / (minTotal - columns.length * padding);
    if (ratio <= 0) return {widths: columns.map(() => Math.floor(available / columns.length)), shrink: 0.72};
    return {widths: min.map(w => Math.floor(padding + (w - padding) * ratio)), shrink: Math.max(0.72, Math.min(1, ratio))};
  }
  const slack = available - minTotal;
  const wanted = natural.map((w, i) => w - (min[i] ?? 0));
  const wantedTotal = sum(wanted);
  return {widths: min.map((w, i) => Math.floor(w + (slack * (wanted[i] ?? 0)) / wantedTotal)), shrink: 1};
}

/** Taille du code (en demi-points) : léger rétrécissement si cela évite un retour à la ligne, plus fort pour un schéma en caractères. */
export function codeSize(text: string, base: number, availablePt: number): number {
  const longest = Math.max(1, ...text.split("\n").map(line => [...line].length));
  const drawing = /[\u2500-\u259F]/.test(text);
  // Un schéma replié est illisible : on compte large, au cas où Consolas serait remplacée par une police moins étroite.
  const ratio = availablePt / (longest * (base / 2) * (drawing ? 0.61 : 0.55));
  if (ratio >= 1) return base;
  return ratio >= (drawing ? 0.5 : 0.9) ? Math.max(8, Math.floor(base * ratio)) : base;
}

export type TextRunPart = {text: string; symbol: boolean};

/** Isole les symboles absents de Calibri et de Consolas, pour les écrire dans une police qui les possède. */
export function splitSymbols(text: string): TextRunPart[] {
  return text.split(/([\u21D0-\u21FF\u21A9-\u21B9\u2139\u2200-\u2210]+)/u)
    .filter(Boolean)
    .map(part => ({text: part, symbol: /^[\u21D0-\u21FF\u21A9-\u21B9\u2139\u2200-\u2210]/u.test(part)}));
}
