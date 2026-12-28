import {App, TFile} from "obsidian";
import type {ObsidocSettings} from "../settings";
import {findHeading, headingKey, plainHeading} from "./headings";
import type {RenderedNote} from "./render";
import {entryLabel, type SourceSet, type TocNote} from "./sources";

export interface TocRow {
  kind: "group" | "note" | "heading";
  depth: number;
  label: string;
  target: string;
  /** Dossier de la note, s'il diffère de celui de la table. */
  folder?: string;
}

export interface OutlineNode {
  title: string;
  target: string;
  children: OutlineNode[];
}

/** Titres d'une note hors titre principal, avec une profondeur commençant à 1. */
function relativeHeadings(note: RenderedNote): {depth: number; label: string; target: string; level: number}[] {
  const own = note.headings.filter(h => h.id !== note.id);
  const top = Math.min(...own.map(h => h.level));
  return own.map(h => ({depth: h.level - top + 1, label: h.text, target: h.id, level: h.level}));
}

function generatedRows(note: RenderedNote, maxDepth: number, offset = 0): TocRow[] {
  return relativeHeadings(note)
    .filter(h => h.depth <= maxDepth)
    .map(h => ({kind: "heading", depth: h.depth + offset, label: h.label, target: h.target}));
}

export function buildToc(app: App, set: SourceSet, notes: RenderedNote[], settings: ObsidocSettings, warnings: Set<string>): TocRow[] {
  if (set.mainToc) return tocMakerRows(app, set.mainToc, notes, settings, warnings, true);

  if (set.kind === "note") {
    return notes.flatMap(note => generatedRows(note, settings.tocDepth, -1));
  }

  const rows: TocRow[] = [];
  let group = "";
  for (const note of notes) {
    if (note.source.group !== group) {
      group = note.source.group;
      if (group) rows.push({kind: "group", depth: 0, label: group.split("/").join(" › "), target: note.id});
    }
    rows.push({kind: "note", depth: 0, label: note.title, target: note.id}, ...generatedRows(note, settings.tocDepth));
  }
  return rows;
}

/**
 * Convertit une note ToC-Maker en lignes de sommaire pointant dans le document.
 *
 * ToC-Maker suit l'ordre des titres dans chaque note. On avance donc un curseur note par note : quand un titre
 * se répète (« Prévention » sous chaque attaque), chaque entrée mène à sa propre section, alors que dans
 * Obsidian toutes ouvrent la première.
 */
export function tocMakerRows(
  app: App, toc: TocNote, notes: RenderedNote[], settings: ObsidocSettings, warnings: Set<string>, complete: boolean,
): TocRow[] {
  const byFile = new Map<TFile, RenderedNote>(notes.map(note => [note.source.file, note]));
  const sections = new Map<RenderedNote, {label: string; targets: number[]}>();
  const ghosts: string[] = [];

  let cursor = -1;
  let previous: RenderedNote | undefined;
  for (const entry of toc.entries) {
    const file = app.metadataCache.getFirstLinkpathDest(entry.path, toc.file.path);
    const note = file ? byFile.get(file) : undefined;
    if (!file || !note) continue;
    if (note !== previous) cursor = -1;
    previous = note;

    let section = sections.get(note);
    if (!section) sections.set(note, section = {label: note.title, targets: []});
    if (entry.heading === null) {
      section.label = entryLabel(entry, file);
      continue;
    }

    let index = findHeading(note.headings, entry.heading, cursor + 1);
    if (index === -1) index = findHeading(note.headings, entry.heading);
    if (index === -1) {
      // ToC-Maker prend aussi les « # commentaires » des blocs de code pour des titres.
      ghosts.push(plainHeading(entry.label));
    } else if (!section.targets.includes(index)) {
      cursor = index;
      section.targets.push(index);
    }
  }

  const folderOf = (note: RenderedNote) => {
    const parent = note.source.file.parent;
    return parent && parent !== toc.file.parent && !parent.isRoot() ? parent.name : undefined;
  };
  const rows: TocRow[] = [];
  let absent = 0;
  for (const [note, {label, targets}] of sections) {
    const folder = folderOf(note);
    rows.push({kind: "note", depth: 0, label, target: note.id, folder});
    const listed = targets.map(i => note.headings[i]).filter(h => h !== undefined && h.id !== note.id) as RenderedNote["headings"];
    if (!listed.length) continue;
    const top = Math.min(...listed.map(h => h.level));
    const deepest = Math.max(...listed.map(h => h.level));
    for (const heading of listed) {
      rows.push({kind: "heading", depth: heading.level - top + 1, label: heading.text, target: heading.id});
    }
    absent += note.headings.filter(h => h.id !== note.id && h.level <= deepest && !listed.includes(h)).length;
  }

  if (complete) {
    for (const note of notes) {
      if (sections.has(note) || note.source.toc) continue;
      const folder = folderOf(note);
      rows.push({kind: "note", depth: 0, label: note.title, target: note.id, folder}, ...generatedRows(note, settings.tocDepth));
    }
  }

  const name = toc.file.path.split("/").slice(-2).join("/").replace(/\.md$/, "");
  if (ghosts.length) {
    const shown = [...new Set(ghosts.filter(g => headingKey(g)))].slice(0, 6).map(g => `« ${g} »`).join(", ");
    warnings.add(`« ${name} » : ${ghosts.length} entrée(s) sans titre correspondant retirée(s) du sommaire (commentaires de code ou titres renommés) : ${shown}${ghosts.length > 6 ? "…" : ""}`);
  }
  if (absent) warnings.add(`« ${name} » : ${absent} titre(s) des notes n'y figurent pas. Régénérez-la avec ToC-Maker pour les inclure.`);
  return rows;
}

/** Arborescence des signets : dossiers, notes, puis tous leurs titres. */
export function buildOutline(set: SourceSet, notes: RenderedNote[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const groups = new Map<string, OutlineNode[]>([["", roots]]);

  const groupChildren = (path: string, target: string): OutlineNode[] => {
    const existing = groups.get(path);
    if (existing) return existing;
    const parts = path.split("/");
    const title = parts.pop() ?? path;
    const node: OutlineNode = {title, target, children: []};
    groupChildren(parts.join("/"), target).push(node);
    groups.set(path, node.children);
    return node.children;
  };

  for (const note of notes) {
    const single = set.kind === "note";
    const siblings = single ? roots : groupChildren(note.source.group, note.id);
    const node: OutlineNode = {title: note.title, target: note.id, children: []};
    if (!single) siblings.push(node);

    const stack: {depth: number; children: OutlineNode[]}[] = [{depth: 0, children: single ? roots : node.children}];
    for (const heading of relativeHeadings(note)) {
      while (stack.length > 1 && (stack[stack.length - 1]?.depth ?? 0) >= heading.depth) stack.pop();
      const child: OutlineNode = {title: heading.label, target: heading.target, children: []};
      stack[stack.length - 1]?.children.push(child);
      stack.push({depth: heading.depth, children: child.children});
    }
  }
  return roots;
}
