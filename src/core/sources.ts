import {App, TFile, TFolder} from "obsidian";
import type {ObsidocSettings} from "../settings";
import {isBlank} from "./markdown";
import {
  cleanNoteLabel, isTocNote, parseToc, TOC_MAKER_DEFAULT_TITLE, TOC_MAKER_ID,
  type TocMakerEntry, type TocMakerSettings,
} from "./toc-maker";

export type ExportTarget = TFile | TFolder | TFile[];

export interface TocNote {
  file: TFile;
  entries: TocMakerEntry[];
}

export interface SourceNote {
  file: TFile;
  markdown: string;
  /** Sous-dossier relatif au dossier exporté, vide à la racine. */
  group: string;
  /** Renseigné si la note est elle-même une table ToC-Maker située dans un sous-dossier. */
  toc: TocNote | null;
}

export interface SourceSet {
  kind: "note" | "collection";
  title: string;
  /** Emplacement dans le coffre, affiché comme surtitre de couverture. */
  location: string;
  notes: SourceNote[];
  /** Table ToC-Maker qui pilote l'ordre et le sommaire du document. */
  mainToc: TocNote | null;
  warnings: string[];
}

const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: "base"});

export function readTocMakerSettings(app: App): TocMakerSettings {
  const plugin = (app as any).plugins?.plugins?.[TOC_MAKER_ID];
  return {
    noteTitle: plugin?.settings?.noteTitle || TOC_MAKER_DEFAULT_TITLE,
    excludePatterns: splitPatterns(plugin?.settings?.excludePatterns ?? ""),
  };
}

export function splitPatterns(patterns: string): string[] {
  return patterns.split(",").map(p => p.trim().toLowerCase()).filter(Boolean);
}

/** Tri de l'explorateur d'Obsidian : à chaque niveau, les notes du dossier puis ses sous-dossiers. */
function listFolder(folder: TFolder): TFile[] {
  const files = folder.children.filter((c): c is TFile => c instanceof TFile && c.extension === "md");
  const folders = folder.children.filter((c): c is TFolder => c instanceof TFolder);
  files.sort((a, b) => collator.compare(a.basename, b.basename));
  folders.sort((a, b) => collator.compare(a.name, b.name));
  return [...files, ...folders.flatMap(listFolder)];
}

export async function collectSources(app: App, target: ExportTarget, settings: ObsidocSettings): Promise<SourceSet> {
  const tocMaker = readTocMakerSettings(app);
  const warnings: string[] = [];

  const readToc = async (file: TFile): Promise<TocNote | null> => {
    const markdown = await app.vault.cachedRead(file);
    return isTocNote(file.basename, markdown, tocMaker.noteTitle) ? {file, entries: parseToc(markdown)} : null;
  };
  const resolve = (entry: TocMakerEntry, from: TFile) => app.metadataCache.getFirstLinkpathDest(entry.path, from.path);

  let root: TFolder | null = null;
  let mainToc: TocNote | null = null;
  let files: TFile[];
  let title: string;
  let kind: SourceSet["kind"] = "collection";

  if (target instanceof TFile) {
    mainToc = settings.tocExpand ? await readToc(target) : null;
    root = target.parent;
    if (mainToc) {
      files = [];
      title = root && !root.isRoot() ? root.name : target.basename;
    } else {
      kind = "note";
      files = [target];
      title = noteTitle(app, target);
    }
  } else if (target instanceof TFolder) {
    root = target;
    title = target.isRoot() ? app.vault.getName() : target.name;
    files = listFolder(target);
    for (const file of files.filter(f => f.parent === target)) {
      mainToc = await readToc(file);
      if (mainToc) break;
    }
  } else {
    files = [...target].sort((a, b) => collator.compare(a.path, b.path));
    root = commonFolder(files);
    title = root && !root.isRoot() ? root.name : app.vault.getName();
    for (const file of files) {
      mainToc = await readToc(file);
      if (mainToc) break;
    }
  }

  if (mainToc) {
    const toc = mainToc;
    const selected = target instanceof TFile ? null : new Set(files.map(f => f.path));
    const ordered: TFile[] = [];
    const missing = new Set<string>();
    for (const entry of toc.entries) {
      const file = resolve(entry, toc.file);
      if (!file) {
        missing.add(entry.path);
      } else if (!ordered.includes(file) && file.extension === "md" && file !== toc.file && (!selected || selected.has(file.path))) {
        ordered.push(file);
      }
    }
    if (missing.size) {
      warnings.push(`Table des matières : note introuvable — ${[...missing].join(", ")}. Régénérez-la avec ToC-Maker.`);
    }

    const extra = files.filter(f => f !== toc.file && !ordered.includes(f));
    const kept = extra.filter(f => !matches(f.path, tocMaker.excludePatterns));
    if (kept.length) {
      warnings.push(`Absentes de la note « ${toc.file.basename} », ajoutées à la fin : ${names(kept)}.`);
    }
    if (kept.length < extra.length) {
      warnings.push(`Ignorées (exclusions de ToC-Maker) : ${names(extra.filter(f => !kept.includes(f)))}.`);
    }
    files = [...ordered, ...kept];
  }

  const excluded = splitPatterns(settings.excludePatterns);
  const explicit = target instanceof TFile && kind === "note";
  const notes: SourceNote[] = [];
  const empty: TFile[] = [];
  for (const file of files) {
    if (!explicit) {
      if (matches(file.path, excluded)) continue;
      if (app.metadataCache.getFileCache(file)?.frontmatter?.pdf === false) continue;
    }
    const markdown = await app.vault.cachedRead(file);
    if (!explicit && settings.skipEmpty && isBlank(markdown)) {
      empty.push(file);
      continue;
    }
    notes.push({
      file,
      markdown,
      group: groupOf(file, root),
      toc: explicit ? null : await readToc(file),
    });
  }
  if (empty.length) warnings.push(`Notes vides ignorées : ${names(empty)}.`);

  return {
    kind,
    title,
    location: kind === "note" || !root ? "" : (root.parent && !root.parent.isRoot() ? root.parent.path.split("/").join(" › ") : ""),
    notes,
    mainToc,
    warnings,
  };
}

export function entryLabel(entry: TocMakerEntry, file: TFile): string {
  return cleanNoteLabel(entry.label, file.basename);
}

function noteTitle(app: App, file: TFile): string {
  const title: unknown = app.metadataCache.getFileCache(file)?.frontmatter?.title;
  return typeof title === "string" && title.trim() ? title.trim() : file.basename;
}

function names(files: TFile[]): string {
  const shown = files.slice(0, 8).map(f => f.basename).join(", ");
  return files.length > 8 ? `${shown} et ${files.length - 8} autres` : shown;
}

function matches(path: string, patterns: string[]): boolean {
  const lower = path.toLowerCase();
  return patterns.some(p => lower.includes(p));
}

function groupOf(file: TFile, root: TFolder | null): string {
  const parent = file.parent;
  if (!parent || parent === root || parent.isRoot()) return "";
  const prefix = root && !root.isRoot() ? `${root.path}/` : "";
  return parent.path.startsWith(prefix) ? parent.path.slice(prefix.length) : parent.path;
}

function commonFolder(files: TFile[]): TFolder | null {
  let folder = files[0]?.parent ?? null;
  while (folder && !folder.isRoot() && !files.every(f => f.path.startsWith(`${folder!.path}/`))) {
    folder = folder.parent;
  }
  return folder;
}
