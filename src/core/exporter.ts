import {App, normalizePath, TFile} from "obsidian";
import {mkdtemp, rm} from "fs/promises";
import {tmpdir} from "os";
import {join} from "path";
import type {ObsidocSettings} from "../settings";
import {buildDocx} from "./docx";
import {buildDocument, buildOverlay, type DocumentInfo, type DocumentParts, type RunningPage} from "./document";
import {installFonts, installMathStyles} from "./fonts";
import {geometry} from "./geometry";
import {buildOutline, buildToc, tocMakerRows, type TocRow} from "./outline";
import {finishPdf, loadPdf, readDestinations} from "./pdf";
import {PrintWindow} from "./print-window";
import {fileUrl, renderNote, resolveLinks, type RenderContext, type RenderedNote} from "./render";
import type {SourceSet} from "./sources";

export interface ExportRequest {
  sources: SourceSet;
  settings: ObsidocSettings;
  title: string;
  subtitle: string;
  author: string;
}

export type FileFormat = "pdf" | "docx";

export interface ExportedFile {
  format: FileFormat;
  bytes: Uint8Array;
  /** Null si Word doit encore calculer la pagination. */
  pages: number | null;
}

export interface ExportResult {
  files: ExportedFile[];
  warnings: string[];
}

export type Progress = (ratio: number, label: string) => void;

const LONG_NOTE_HEADINGS = 8;
const MAX_PASSES = 4;

export function formatsOf(output: ObsidocSettings["output"]): FileFormat[] {
  return output === "both" ? ["pdf", "docx"] : [output];
}

/** Rend les notes une seule fois, puis produit chaque format demandé. */
export async function exportDocument(app: App, request: ExportRequest, formats: FileFormat[], progress: Progress, signal: AbortSignal): Promise<ExportResult> {
  const {sources, settings} = request;
  if (!sources.notes.length) throw new Error("Aucune note à exporter.");

  const warnings = new Set(sources.warnings);
  const geo = geometry(settings);
  const single = sources.kind === "note";
  const workDir = await mkdtemp(join(tmpdir(), "obsidoc-"));

  try {
    const context: RenderContext = {app, workDir, width: geo.contentWidth, showCodeLanguage: settings.codeLanguage, plainDiagrams: formats.includes("docx"), warnings, signal};
    const notes: RenderedNote[] = [];
    for (const [i, source] of sources.notes.entries()) {
      signal.throwIfAborted();
      progress(0.6 * (i / sources.notes.length), `Rendu de « ${source.file.basename} »`);
      notes.push(await renderNote(context, source, i, single ? request.title : source.file.basename));
    }
    resolveLinks(app, notes, settings.linkPageNumbers);

    const info: DocumentInfo = {
      title: request.title,
      subtitle: request.subtitle,
      author: request.author,
      mention: settings.mention,
      location: sources.location,
      date: new Date(),
      logoUrl: logoUrl(app, settings, warnings),
    };
    const headingCount = notes.reduce((n, note) => n + note.headings.length, 0);
    const wantsToc = settings.toc === "always" || (settings.toc === "auto" && (!single || headingCount >= LONG_NOTE_HEADINGS));
    const nestedToc = new Map<RenderedNote, TocRow[]>();
    for (const note of notes) {
      if (note.source.toc) nestedToc.set(note, tocMakerRows(app, note.source.toc, notes, settings, warnings, false));
    }

    const parts: DocumentParts = {
      info,
      settings,
      geometry: geo,
      notes,
      toc: wantsToc ? buildToc(app, sources, notes, settings, warnings) : [],
      nestedToc,
      outline: buildOutline(sources, notes),
      single,
      cover: settings.cover === "always" || (settings.cover === "auto" && !single),
      fontCss: await installFonts(workDir),
      mathCss: notes.some(note => note.body.querySelector("mjx-container")) ? await installMathStyles(workDir) : "",
      customCss: await readCustomCss(app, settings, warnings),
    };

    const files: ExportedFile[] = [];
    if (formats.includes("docx")) {
      signal.throwIfAborted();
      progress(0.62, "Création du document Word");
      files.push({format: "docx", ...await buildDocx(parts, warnings)});
    }
    if (formats.includes("pdf")) files.unshift({format: "pdf", ...await printPdf(parts, workDir, warnings, progress, signal)});
    signal.throwIfAborted();
    progress(1, "Terminé");
    return {files, warnings: [...warnings]};
  } finally {
    await rm(workDir, {recursive: true, force: true}).catch(error => console.warn("Obsidoc : dossier temporaire non supprimé", workDir, error));
  }
}

async function printPdf(parts: DocumentParts, workDir: string, warnings: Set<string>, progress: Progress, signal: AbortSignal): Promise<{bytes: Uint8Array; pages: number}> {
  const {settings, info, geometry: geo, nestedToc} = parts;
  signal.throwIfAborted();
  progress(0.68, "Mise en page");
  const printer = PrintWindow.open(workDir, geo);
  try {
    await printer.load(buildDocument(parts), "document.html");
    for (const image of await printer.fit()) warnings.add(`Image illisible, remplacée par un repère : ${image}`);

    // Les numéros de page dépendent de la pagination, qui peut dépendre d'eux : on imprime jusqu'à ce que rien ne bouge.
    let bytes = await printer.print(true);
    let pdf = await loadPdf(bytes);
    let destinations = readDestinations(pdf);
    const numbered = parts.toc.length > 0 || nestedToc.size > 0 || settings.linkPageNumbers;
    for (let pass = 1; numbered && pass < MAX_PASSES; pass++) {
      signal.throwIfAborted();
      progress(0.7 + pass * 0.04, "Numérotation de la table des matières");
      const pages = Object.fromEntries(Array.from(destinations, ([id, dest]) => [id, dest.page]));
      await printer.setPages(pages, "(p. %)");
      bytes = await printer.print(true);
      pdf = await loadPdf(bytes);
      const next = readDestinations(pdf);
      const stable = Array.from(next).every(([id, dest]) => pages[id] === dest.page);
      destinations = next;
      if (stable) break;
      if (pass === MAX_PASSES - 1) warnings.add("La pagination n'a pas pu être stabilisée : certains numéros de la table des matières peuvent être décalés d'une page.");
    }

    signal.throwIfAborted();
    const pageCount = pdf.getPageCount();
    let overlay: Uint8Array | null = null;
    let running: RunningPage[] = [];
    if (settings.headerFooter) {
      progress(0.88, "En-têtes et pieds de page");
      running = runningPages(parts, destinations, pageCount);
      await printer.load(buildOverlay(parts, running), "overlay.html");
      overlay = await printer.print(false);
    }

    progress(0.95, "Signets et métadonnées");
    const finished = await finishPdf(pdf, {info, language: settings.language, outline: parts.outline, destinations, overlay, running});
    return {bytes: finished, pages: pageCount};
  } finally {
    printer.close();
  }
}

/** En-tête : titre du document et note en cours. Omis sur la couverture et sur la page où une note commence. */
function runningPages(parts: DocumentParts, destinations: Map<string, {page: number}>, pageCount: number): RunningPage[] {
  const starts = parts.notes.map(note => ({title: note.title, page: destinations.get(note.id)?.page ?? 0})).filter(s => s.page > 0);
  const pages: RunningPage[] = [];
  let current = "";
  for (let page = 1; page <= pageCount; page++) {
    const opening = starts.filter(s => s.page === page);
    if (opening.length) current = opening[opening.length - 1]?.title ?? current;
    if (parts.cover && page === 1) {
      pages.push({header: null, footer: false});
      continue;
    }
    const first = page === (parts.cover ? 2 : 1);
    const hidden = first || (opening.length > 0 && (parts.settings.chapterPageBreak || parts.single));
    pages.push({header: hidden ? null : {left: parts.info.title, right: parts.single ? "" : current}, footer: true});
  }
  return pages;
}

function logoUrl(app: App, settings: ObsidocSettings, warnings: Set<string>): string {
  if (!settings.logoPath) return "";
  const file = app.vault.getAbstractFileByPath(normalizePath(settings.logoPath));
  if (file instanceof TFile) return fileUrl(app, file);
  warnings.add(`Logo introuvable : ${settings.logoPath}`);
  return "";
}

async function readCustomCss(app: App, settings: ObsidocSettings, warnings: Set<string>): Promise<string> {
  if (!settings.customCssPath) return "";
  const path = normalizePath(settings.customCssPath);
  if (await app.vault.adapter.exists(path)) return app.vault.adapter.read(path);
  warnings.add(`Feuille de style introuvable : ${settings.customCssPath}`);
  return "";
}
