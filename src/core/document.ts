import type {DocLanguage, ObsidocSettings} from "../settings";
import printCss from "../styles/print.css";
import {readableOnWhite} from "./color";
import type {Geometry} from "./geometry";
import type {OutlineNode, TocRow} from "./outline";
import type {RenderedNote} from "./render";

export interface DocumentInfo {
  title: string;
  subtitle: string;
  author: string;
  mention: string;
  location: string;
  date: Date;
  logoUrl: string;
}

export interface DocumentParts {
  info: DocumentInfo;
  settings: ObsidocSettings;
  geometry: Geometry;
  notes: RenderedNote[];
  toc: TocRow[];
  /** Sommaires des tables ToC-Maker situées dans des sous-dossiers, par note. */
  nestedToc: Map<RenderedNote, TocRow[]>;
  outline: OutlineNode[];
  single: boolean;
  cover: boolean;
  fontCss: string;
  mathCss: string;
  customCss: string;
}

export const TOC_TITLES: Record<DocLanguage, string> = {
  fr: "Table des matières",
  en: "Table of contents",
};

export function formatDate(date: Date, language: DocLanguage): string {
  return new Intl.DateTimeFormat(language === "fr" ? "fr-FR" : "en-GB", {day: "numeric", month: "long", year: "numeric"}).format(date);
}

export function esc(text: string): string {
  return text.replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;"})[c] ?? c);
}

/** Vrai si la table tient avec le texte sur la première page (note seule et courte). */
function inlineToc(parts: DocumentParts): boolean {
  return parts.single && !parts.cover && parts.toc.length <= 18;
}

function tocRows(rows: TocRow[]): string {
  return rows.map((row, i) => {
    if (row.kind === "group") return `<div class="od-toc-group">${esc(row.label)}</div>`;
    const lone = row.kind === "note" && rows[i + 1]?.kind !== "heading";
    const classes = `od-toc-row od-toc-${row.kind}${lone ? " is-last" : ""}${row.depth >= 3 ? " od-toc-deep" : ""}`;
    const folder = row.folder ? `<span class="od-toc-folder">${esc(row.folder)}</span>` : "";
    return `<a class="${classes}" style="--depth:${row.depth}" href="#${row.target}">`
      + `<span class="od-toc-label">${esc(row.label)}${folder}</span><span class="od-toc-fill"></span>`
      + `<span class="od-toc-page" data-page="${row.target}"></span></a>`;
  }).join("\n");
}

function cover({info, settings}: DocumentParts): string {
  const long = info.title.length > 60 ? " is-long" : "";
  return `<section class="od-cover">
${info.logoUrl ? `<img class="od-cover-logo" src="${esc(info.logoUrl)}" alt="">` : ""}
<div class="od-cover-main">
${info.location ? `<div class="od-cover-location">${esc(info.location)}</div>` : ""}
<h1 class="od-cover-title${long}">${esc(info.title)}</h1>
${info.subtitle ? `<p class="od-cover-subtitle">${esc(info.subtitle)}</p>` : ""}
<div class="od-cover-rule"></div>
</div>
<div class="od-cover-meta">
<div>${info.author ? `<b>${esc(info.author)}</b>` : ""}${esc(formatDate(info.date, settings.language))}</div>
${info.mention ? `<div class="od-mention">${esc(info.mention)}</div>` : ""}
</div>
</section>`;
}

function masthead({info, settings}: DocumentParts): string {
  const byline = [info.author, formatDate(info.date, settings.language), info.mention].filter(Boolean).map(esc).join(" · ");
  return `<header class="od-masthead"><h1>${esc(info.title)}</h1>
${info.subtitle ? `<p class="od-subtitle">${esc(info.subtitle)}</p>` : ""}
<p class="od-byline">${byline}</p></header>`;
}

function chapter(note: RenderedNote, parts: DocumentParts): string {
  const nested = parts.nestedToc.get(note);
  const body = nested ? `<div class="od-body">${tocRows(nested)}</div>` : note.body.outerHTML;
  if (parts.single) return `<section class="od-chapter" id="${note.id}">${body}</section>`;
  const folder = note.source.group ? `<div class="od-chapter-folder">${esc(note.source.group.split("/").join(" › "))}</div>` : "";
  return `<section class="od-chapter"><header class="od-chapter-head" id="${note.id}">${folder}<h1 class="od-chapter-title">${esc(note.title)}</h1></header>${body}</section>`;
}

function outlineTargets(nodes: OutlineNode[]): string[] {
  return nodes.flatMap(node => [node.target, ...outlineTargets(node.children)]);
}

export function accentVariables(accent: string): string {
  const solid = readableOnWhite(accent, 3) ?? "rgb(15, 118, 110)";
  const ink = readableOnWhite(accent, 5) ?? solid;
  return `--accent:${solid};--accent-ink:${ink}`;
}

export function buildDocument(parts: DocumentParts): string {
  const {info, settings, geometry: g, notes, toc} = parts;
  const m = g.margin;

  const pageCss = `
@page { size: ${g.width}mm ${g.height}mm; margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }
@page cover { margin: 0; }
body { ${accentVariables(settings.accent)}; --page-width:${g.width}mm; --page-height:${g.height}mm; --image-max:${Math.floor(g.contentHeight * 0.86)}px; }
main { width: ${g.contentWidth}px; }`;

  const inline = inlineToc(parts);
  const tocHtml = toc.length
    ? `<nav class="od-toc${inline ? " is-inline" : ""}"><h2 class="od-toc-title">${esc(TOC_TITLES[settings.language])}</h2>\n${tocRows(toc)}</nav>`
    : "";

  // Chromium ne crée de destination PDF que pour les ancres visées par un lien : ces liens masqués couvrent les signets.
  const anchors = [...new Set(outlineTargets(parts.outline))].map(id => `<a href="#${id}"></a>`).join("");

  return `<!doctype html>
<html lang="${settings.language}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src file: data:; font-src file: data:; style-src 'unsafe-inline'">
<title>${esc(info.title)}</title>
<style>${parts.fontCss}</style>
<style>${parts.mathCss.replace(/<\/style/gi, "<\\/style")}</style>
<style>${printCss}</style>
<style>${pageCss}</style>
<style>${parts.customCss.replace(/<\/style/gi, "<\\/style")}</style>
</head>
<body class="style-${settings.style}${settings.pageSize === "A5" ? " is-a5" : ""}">
${parts.cover ? cover(parts) : ""}
<main class="${settings.chapterPageBreak ? "od-paged" : ""}">
${!parts.cover ? masthead(parts) : ""}
${tocHtml}
${notes.map(note => chapter(note, parts)).join("\n")}
<nav class="od-anchors">${anchors}</nav>
</main>
</body>
</html>`;
}

export interface RunningPage {
  header: {left: string; right: string} | null;
  footer: boolean;
}

/** Calque d'en-têtes et de pieds de page : un document d'une page par page du PDF, superposé ensuite. */
export function buildOverlay(parts: Pick<DocumentParts, "info" | "settings" | "geometry" | "fontCss">, pages: RunningPage[]): string {
  const {info, settings, geometry: g} = parts;
  const m = g.margin;
  const body = pages.map((page, i) => `<section>${
    page.header ? `<header><span>${esc(page.header.left)}</span><span>${esc(page.header.right)}</span></header>` : ""
  }${
    page.footer ? `<footer><span>${esc([info.author, info.mention].filter(Boolean).join(" · "))}</span><span class="n">${i + 1}<i> / ${pages.length}</i></span></footer>` : ""
  }</section>`).join("\n");

  return `<!doctype html><html lang="${settings.language}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src file:; style-src 'unsafe-inline'">
<style>${parts.fontCss}
@page { size: ${g.width}mm ${g.height}mm; margin: 0; }
* { box-sizing: border-box; margin: 0; }
body { ${accentVariables(settings.accent)}; font: 400 8pt/1.35 "OD Sans", sans-serif; color: #6b7280; }
section { position: relative; width: ${g.width}mm; height: ${g.height}mm; overflow: hidden; break-after: page; }
section:last-child { break-after: auto; }
header, footer { position: absolute; left: ${m.left}mm; right: ${m.right}mm; display: flex; justify-content: space-between; gap: 8mm; }
header { top: ${m.top * 0.48}mm; padding-bottom: 1.6mm; border-bottom: 0.2mm solid #d7dce2; }
footer { bottom: ${m.bottom * 0.46}mm; }
span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
header span { max-width: 58%; }
header span:last-child { color: #374151; }
.n { flex: none; color: var(--accent-ink); font-weight: 600; font-variant-numeric: tabular-nums; }
.n i { color: #6b7280; font-style: normal; font-weight: 400; }
</style></head><body>${body}</body></html>`;
}
