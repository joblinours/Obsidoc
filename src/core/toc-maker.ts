import {headingKey} from "./headings.ts";

/** Lecture des notes générées par le plugin ToC-Maker (https://github.com/joblinours/ToC-Maker). */

export interface TocMakerEntry {
  /** Chemin du lien, sans extension ni `#titre`. */
  path: string;
  /** Titre visé, ou null si l'entrée désigne la note elle-même. */
  heading: string | null;
  /** Libellé affiché. */
  label: string;
}

export interface TocMakerSettings {
  noteTitle: string;
  excludePatterns: string[];
}

export const TOC_MAKER_ID = "toc-maker";
export const TOC_MAKER_DEFAULT_TITLE = "Table of content";

const LINE = /^\s*[-*+]\s+\[\[(.+)\]\]\s*$/;

/**
 * Analyse une ligne `- [[chemin#titre|libellé]]`.
 *
 * ToC-Maker recopie le titre tel quel : il peut donc contenir `|`, `#` ou des crochets, ce qui casse
 * une lecture naïve du lien. Comme le libellé répète toujours le titre, on s'en sert pour couper au bon endroit.
 */
export function parseTocLine(line: string): TocMakerEntry | null {
  const inner = LINE.exec(line)?.[1];
  if (!inner) return null;

  const hash = inner.indexOf("#");
  const firstPipe = inner.indexOf("|");

  if (hash === -1 || (firstPipe !== -1 && firstPipe < hash)) {
    const path = firstPipe === -1 ? inner : inner.slice(0, firstPipe);
    const label = firstPipe === -1 ? inner.split("/").pop() ?? inner : inner.slice(firstPipe + 1);
    return {path: path.trim(), heading: null, label: label.trim()};
  }

  const path = inner.slice(0, hash).trim();
  const rest = inner.slice(hash + 1);
  for (let pipe = rest.indexOf("|"); pipe !== -1; pipe = rest.indexOf("|", pipe + 1)) {
    const heading = rest.slice(0, pipe).trim();
    if (heading === rest.slice(pipe + 1).trim()) return {path, heading, label: heading};
  }

  const pipe = rest.lastIndexOf("|");
  const heading = (pipe === -1 ? rest : rest.slice(0, pipe)).trim();
  return {path, heading, label: (pipe === -1 ? rest : rest.slice(pipe + 1)).trim()};
}

export function stripFrontmatter(markdown: string): string {
  return markdown.replace(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, "");
}

export function parseToc(markdown: string): TocMakerEntry[] {
  return stripFrontmatter(markdown).split(/\r?\n/)
    .map(parseTocLine)
    .filter((entry): entry is TocMakerEntry => entry !== null && entry.path !== "");
}

/** Nom de fichier que ToC-Maker donne à sa note (mêmes remplacements que le plugin). */
export function tocFileBasename(noteTitle: string): string {
  return ((noteTitle || "").trim() || TOC_MAKER_DEFAULT_TITLE).replace(/[\\/:*?"<>|]/g, "-").trim();
}

/**
 * Reconnaît une note ToC-Maker à sa structure : presque uniquement une liste de liens, dont au moins un
 * porte la signature du plugin (`dossier -> note`, ou un lien de titre dont le libellé répète le titre).
 * Le nom de la note, lorsqu'il correspond au réglage de ToC-Maker, dispense de cette signature.
 */
export function isTocNote(basename: string, markdown: string, noteTitle: string): boolean {
  const lines = stripFrontmatter(markdown).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const body = lines.filter(line => !/^#{1,6}\s/.test(line));
  const entries = body.map(parseTocLine).filter((e): e is TocMakerEntry => e !== null);
  if (!entries.length || entries.length < body.length * 0.9) return false;

  const names = [noteTitle, TOC_MAKER_DEFAULT_TITLE].map(name => headingKey(tocFileBasename(name)));
  if (names.includes(headingKey(basename))) return true;
  return entries.some(e => e.heading === null ? / -> /.test(e.label) : e.heading === e.label);
}

/** Retire le préfixe `dossier -> ` que ToC-Maker ajoute aux noms de notes. */
export function cleanNoteLabel(label: string, basename: string): string {
  return label.endsWith(` -> ${basename}`) ? basename : label;
}
