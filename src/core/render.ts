import {App, Component, FileSystemAdapter, getLinkpath, loadPrism, MarkdownRenderer, parseLinktext, requestUrl, TFile} from "obsidian";
import {writeFile} from "fs/promises";
import {join} from "path";
import {pathToFileURL} from "url";
import {readableOnWhite} from "./color";
import {findHeading, headingKeys, sameTitle, type NoteHeading} from "./headings";
import {prepareMarkdown} from "./markdown";
import type {SourceNote} from "./sources";

export interface RenderedNote {
  source: SourceNote;
  /** Ancre du début de la note. */
  id: string;
  title: string;
  body: HTMLElement;
  headings: NoteHeading[];
  blocks: Map<string, string>;
}

export interface RenderContext {
  app: App;
  /** Dossier temporaire de l'export, où sont copiées les images distantes. */
  workDir: string;
  /** Largeur utile de la page, en pixels CSS. */
  width: number;
  showCodeLanguage: boolean;
  /** Diagrammes sans HTML incorporé, convertibles en image pour Word. */
  plainDiagrams: boolean;
  warnings: Set<string>;
  signal: AbortSignal;
}

const QUIET_MS = 200;
const MAX_WAIT_MS = 15_000;
const IMAGE_EXT = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp)$/i;

const UI_LEFTOVERS = [
  "script", "style", "link", "button", ".frontmatter", ".frontmatter-container", ".metadata-container",
  ".copy-code-button", ".edit-block-button", ".callout-fold", ".collapse-indicator", ".heading-collapse-indicator",
  ".list-collapse-indicator", ".markdown-embed-link", ".file-embed-link", ".mod-header", ".mod-footer", ".footnote-backref",
].join(",");

const LANGUAGE_ALIASES: Record<string, string> = {
  kql: "sql", ps1: "powershell", sh: "bash", shell: "bash", zsh: "bash", console: "bash", yml: "yaml", py: "python", js: "javascript", ts: "typescript",
};
const LANGUAGE_NAMES: Record<string, string> = {
  kql: "KQL", sql: "SQL", json: "JSON", yaml: "YAML", yml: "YAML", xml: "XML", html: "HTML", css: "CSS", php: "PHP", yara: "YARA", spl: "SPL",
  js: "JavaScript", javascript: "JavaScript", ts: "TypeScript", typescript: "TypeScript", powershell: "PowerShell", ps1: "PowerShell", cpp: "C++", csharp: "C#",
};

export async function renderNote(ctx: RenderContext, source: SourceNote, index: number, title: string): Promise<RenderedNote> {
  const {app} = ctx;
  const {file} = source;
  const id = `n${index}`;
  const cache = app.metadataCache.getFileCache(file);
  const markdown = prepareMarkdown(source.markdown, new Set(Object.keys(cache?.blocks ?? {})), ctx.plainDiagrams || document.body.classList.contains("theme-dark"));

  // Le conteneur doit rester « visible » pour Obsidian : Mermaid et certains plugins mesurent leur rendu.
  const host = document.body.createDiv({cls: "obsidoc-render-host"});
  host.style.width = `${ctx.width}px`;
  const component = new Component();
  component.load();

  try {
    await MarkdownRenderer.render(app, markdown, host, file.path, component);
    await settle(host, ctx.signal);
    dropHidden(host);
    freezeCanvases(host);

    const body = document.createElement("div");
    body.className = "od-body";
    body.append(...Array.from(host.cloneNode(true).childNodes));

    dropInterface(body);
    await embedMedia(ctx, body, source);
    flattenEmbeds(body);
    await decorateCode(body, ctx.showCodeLanguage);
    cleanTables(body);
    cleanTasks(body);
    fixInlineColors(body);
    tidyBlocks(body);

    const headings = indexHeadings(body, id);
    const blocks = new Map<string, string>();
    for (const span of Array.from(body.querySelectorAll<HTMLElement>("[class^='od-block-']"))) {
      const blockId = span.className.slice("od-block-".length);
      span.id = `${id}-b-${blockId}`;
      blocks.set(blockId, span.id);
    }

    const note: RenderedNote = {source, id, title, body, headings, blocks};
    mergeTitle(note);
    trimRules(body);
    return note;
  } finally {
    component.unload();
    host.remove();
  }
}

/** Attend la fin des rendus asynchrones (transclusions, Mermaid, Dataview…) : plus aucune mutation du DOM. */
async function settle(host: HTMLElement, signal: AbortSignal): Promise<void> {
  const started = Date.now();
  let last = started;
  const observer = new MutationObserver(() => { last = Date.now(); });
  observer.observe(host, {childList: true, subtree: true, characterData: true, attributes: true});
  try {
    for (;;) {
      signal.throwIfAborted();
      await new Promise(resolve => window.setTimeout(resolve, 25));
      const now = Date.now();
      const pending = host.querySelector(".internal-embed:not(.is-loaded), .math:not(.is-loaded), .mermaid:empty, .block-language-dataview:empty") !== null;
      // Un élément « en attente » peut le rester (version d'Obsidian sans ces classes) : on ne lui accorde que 3 s de calme.
      if (now - last >= (pending ? 3000 : QUIET_MS) || now - started > MAX_WAIT_MS) return;
    }
  } finally {
    observer.disconnect();
  }
}

/**
 * Retire ce qu'Obsidian ou un plugin masque à l'écran (cellules fusionnées de Sheets, par exemple) : la feuille de
 * style d'impression ne connaît pas ces règles. Les contenus repliés, eux, sont conservés pour être imprimés.
 */
function dropHidden(host: HTMLElement): void {
  const hidden = Array.from(host.querySelectorAll<HTMLElement>("*"))
    .filter(el => !el.matches(".callout-content, details > *, svg *, mjx-container *") && getComputedStyle(el).display === "none");
  for (const el of hidden) el.remove();
}

/** Un canvas cloné est vide : on remplace les graphiques dessinés ainsi par une image. */
function freezeCanvases(host: HTMLElement): void {
  for (const canvas of Array.from(host.querySelectorAll("canvas"))) {
    try {
      const img = document.createElement("img");
      img.src = canvas.toDataURL("image/png");
      img.width = canvas.clientWidth;
      canvas.replaceWith(img);
    } catch {
      canvas.remove();
    }
  }
}

function dropInterface(body: HTMLElement): void {
  for (const el of Array.from(body.querySelectorAll(UI_LEFTOVERS))) el.remove();
  for (const el of Array.from(body.querySelectorAll<HTMLElement>("*"))) {
    for (const attr of ["dir", "aria-label", "data-tooltip-position", "contenteditable", "tabindex", "onclick", "onload", "onerror"]) el.removeAttribute(attr);
  }
  // Callouts repliés et blocs <details> : tout ce qui est masqué à l'écran doit être lisible sur papier.
  for (const el of Array.from(body.querySelectorAll<HTMLElement>(".callout-content"))) el.removeAttribute("style");
  for (const el of Array.from(body.querySelectorAll<HTMLElement>(".callout"))) el.classList.remove("is-collapsed", "is-collapsible");
  for (const el of Array.from(body.querySelectorAll("details"))) el.setAttribute("open", "");
}

async function embedMedia(ctx: RenderContext, body: HTMLElement, source: SourceNote): Promise<void> {
  for (const embed of Array.from(body.querySelectorAll<HTMLElement>(".internal-embed"))) {
    if (embed.classList.contains("markdown-embed")) continue;
    const link = embed.getAttribute("src") ?? "";
    const path = getLinkpath(link);
    const target = ctx.app.metadataCache.getFirstLinkpathDest(path, embedOrigin(ctx.app, embed, source.file).path);
    const rendered = embed.querySelector("img, svg");

    if (target && IMAGE_EXT.test(target.path)) {
      const img = document.createElement("img");
      img.src = fileUrl(ctx.app, target);
      copySize(embed, embed.querySelector("img"), img);
      const alt = embed.getAttribute("alt") ?? "";
      const caption = alt && alt !== link && alt !== target.name && !/^\d+(x\d+)?$/.test(alt) ? alt : "";
      img.alt = caption || target.basename;
      if (caption) img.dataset.caption = caption;
      embed.replaceWith(img);
    } else if (target && rendered) {
      // Excalidraw, Canvas… : le plugin concerné a déjà produit une image.
      embed.replaceWith(rendered);
    } else if (target) {
      embed.replaceWith(placeholder("Fichier joint", target.name));
      ctx.warnings.add(`« ${source.file.basename} » : le fichier joint « ${target.name} » ne peut pas être affiché dans un PDF.`);
    } else {
      embed.replaceWith(placeholder("Introuvable", path || link));
      ctx.warnings.add(`« ${source.file.basename} » : « ${path || link} » est introuvable.`);
    }
  }

  for (const el of Array.from(body.querySelectorAll<HTMLElement>("iframe, video, audio, object, embed"))) {
    const url = el.getAttribute("src") ?? el.getAttribute("data") ?? "";
    const card = placeholder(el.tagName === "AUDIO" ? "Audio" : el.tagName === "VIDEO" ? "Vidéo" : "Contenu web", url || "contenu intégré");
    if (/^https?:/.test(url)) {
      const link = document.createElement("a");
      link.href = url;
      link.textContent = url;
      card.lastElementChild?.replaceChildren(link);
    }
    el.replaceWith(card);
  }

  await Promise.all(Array.from(body.querySelectorAll("img")).map(async (img, i) => {
    const src = img.getAttribute("src") ?? "";
    img.removeAttribute("srcset");
    img.removeAttribute("loading");
    if (/^(?:data|file):/i.test(src)) return;
    const local = localResource(src);
    if (local) {
      img.src = local;
      return;
    }
    try {
      img.src = await download(src, ctx.workDir, `${hash(source.file.path)}-${i}`);
    } catch {
      img.replaceWith(placeholder("Image inaccessible", img.alt || src));
      ctx.warnings.add(`« ${source.file.basename} » : image distante inaccessible (${src}).`);
    }
  }));
}

/** Une image citée dans une note transcluse se résout depuis cette note, pas depuis la note exportée. */
function embedOrigin(app: App, embed: HTMLElement, file: TFile): TFile {
  const parents: string[] = [];
  for (let el = embed.parentElement?.closest(".markdown-embed"); el; el = el.parentElement?.closest(".markdown-embed")) {
    parents.unshift(el.getAttribute("src") ?? "");
  }
  return parents.reduce((from, link) => app.metadataCache.getFirstLinkpathDest(getLinkpath(link), from.path) ?? from, file);
}

function copySize(embed: HTMLElement, rendered: Element | null, img: HTMLImageElement): void {
  for (const name of ["width", "height"]) {
    const value = embed.getAttribute(name) ?? rendered?.getAttribute(name);
    if (value && /^\d+$/.test(value)) img.setAttribute(name, value);
  }
}

export function fileUrl(app: App, file: TFile): string {
  const adapter = app.vault.adapter;
  if (!(adapter instanceof FileSystemAdapter)) throw new Error("Ce coffre n'est pas stocké sur le disque.");
  return pathToFileURL(adapter.getFullPath(file.path)).href;
}

/** `app://<id>/chemin/absolu?horodatage` → `file:///chemin/absolu`. */
function localResource(src: string): string | null {
  const match = /^app:\/\/[^/]+\/([^?#]+)/.exec(src);
  if (!match?.[1]) return null;
  const path = decodeURIComponent(match[1]);
  return pathToFileURL(/^[A-Za-z]:/.test(path) ? path : `/${path}`).href;
}

async function download(src: string, workDir: string, name: string): Promise<string> {
  let data: ArrayBuffer;
  let type: string;
  if (src.startsWith("blob:")) {
    const response = await fetch(src);
    data = await response.arrayBuffer();
    type = response.headers.get("content-type") ?? "";
  } else {
    const url = src.startsWith("//") ? `https:${src}` : src;
    if (!/^https?:/i.test(url)) throw new Error(`Adresse non prise en charge : ${src}`);
    const response = await Promise.race([
      requestUrl({url}),
      new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("Délai dépassé")), 20_000)),
    ]);
    data = response.arrayBuffer;
    type = response.headers["content-type"] ?? response.headers["Content-Type"] ?? "";
  }
  if (type && !type.startsWith("image/") && !type.startsWith("application/octet-stream")) throw new Error(`Type inattendu : ${type}`);
  const ext = type.includes("svg") ? ".svg" : "";
  const path = join(workDir, `img-${name}${ext}`);
  await writeFile(path, new Uint8Array(data));
  return pathToFileURL(path).href;
}

function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function placeholder(kind: string, name: string): HTMLElement {
  const card = document.createElement("span");
  card.className = "od-missing";
  card.append(Object.assign(document.createElement("b"), {textContent: kind}), Object.assign(document.createElement("span"), {textContent: name}));
  return card;
}

function flattenEmbeds(body: HTMLElement): void {
  // Du plus profond au plus englobant, pour ne jamais travailler sur un élément déjà détaché.
  for (const embed of Array.from(body.querySelectorAll<HTMLElement>(".markdown-embed")).reverse()) {
    const content = embed.querySelector(".markdown-embed-content") ?? embed;
    const inner = content.querySelector(".markdown-preview-sizer, .markdown-preview-view") ?? content;
    const block = document.createElement("div");
    block.className = "od-embed";
    block.append(...Array.from(inner.childNodes));
    const parent = embed.parentElement;
    if (parent?.tagName === "P") splitParagraph(parent, embed, block);
    else embed.replaceWith(block);
  }
}

/** Sort un bloc d'un paragraphe, où il serait du HTML invalide que le navigateur couperait n'importe comment. */
function splitParagraph(paragraph: Element, child: Node, block: Element): void {
  const after = paragraph.cloneNode(false) as Element;
  while (child.nextSibling) after.append(child.nextSibling);
  child.parentNode?.removeChild(child);
  paragraph.after(block, after);
}

async function decorateCode(body: HTMLElement, showLanguage: boolean): Promise<void> {
  const prism = await loadPrism();
  for (const code of Array.from(body.querySelectorAll<HTMLElement>("pre > code"))) {
    const pre = code.parentElement as HTMLElement;
    const language = /(?:^|\s)language-(\S+)/.exec(code.className)?.[1]?.toLowerCase() ?? "";
    if (language && !code.querySelector(".token")) {
      const name = LANGUAGE_ALIASES[language] ?? language;
      const grammar = prism?.languages?.[name];
      if (grammar) code.innerHTML = prism.highlight(code.textContent ?? "", grammar, name);
    }
    // Une dernière ligne vide ajouterait un blanc sous le code.
    const last = code.lastChild;
    if (last?.nodeType === Node.TEXT_NODE) last.textContent = (last.textContent ?? "").replace(/\s+$/, "");
    if (!code.textContent?.trim()) {
      pre.remove();
      continue;
    }
    pre.removeAttribute("class");
    pre.className = "od-code";
    if (showLanguage && /^[a-z][\w+#.-]{0,19}$/.test(language)) {
      pre.dataset.lang = LANGUAGE_NAMES[language] ?? language.charAt(0).toUpperCase() + language.slice(1);
    }
  }
}

function cleanTables(body: HTMLElement): void {
  for (const table of Array.from(body.querySelectorAll("table"))) {
    const head = table.tHead;
    if (head && !head.textContent?.trim() && !head.querySelector("img, svg")) head.remove();
  }
}

function cleanTasks(body: HTMLElement): void {
  for (const box of Array.from(body.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))) {
    const mark = document.createElement("span");
    const state = box.closest("[data-task]")?.getAttribute("data-task")?.trim() ?? "";
    mark.className = "od-check";
    if (box.hasAttribute("checked") || state) mark.classList.add(state === "-" ? "is-cancelled" : state === "/" ? "is-partial" : "is-done");
    box.replaceWith(mark);
  }
}

/** Un texte coloré pour un thème sombre (jaune, blanc…) serait illisible sur papier. */
function fixInlineColors(body: HTMLElement): void {
  // Le canvas traduit toute notation CSS (« white », hsl…) en #rrggbb ou rgba().
  const canvas = document.createElement("canvas").getContext("2d");
  const normalize = (color: string): string => {
    if (!canvas) return color;
    canvas.fillStyle = "#000";
    canvas.fillStyle = color;
    return canvas.fillStyle;
  };
  for (const el of Array.from(body.querySelectorAll<HTMLElement>("[style*='color'], font[color]"))) {
    if (el.hasAttribute("color")) {
      el.style.color = el.getAttribute("color") ?? "";
      el.removeAttribute("color");
    }
    if (el.closest("svg, mjx-container") || el.style.backgroundColor || el.style.background) continue;
    const readable = el.style.color && readableOnWhite(normalize(el.style.color), 3);
    if (readable) el.style.color = readable;
  }
}

function tidyBlocks(body: HTMLElement): void {
  for (const img of Array.from(body.querySelectorAll("img"))) isolateImage(img);
  for (const p of Array.from(body.querySelectorAll("p"))) {
    if (isEmptyBlock(p)) p.remove();
  }
  for (const li of Array.from(body.querySelectorAll("li")).reverse()) {
    if (isEmptyBlock(li)) li.remove();
    else if (li.querySelector(":scope > :is(pre, figure, table, .callout, .od-embed, .mermaid)")) li.classList.add("od-roomy");
  }
  for (const p of Array.from(body.querySelectorAll("p"))) {
    const introduces = p.nextElementSibling?.matches("pre, ul, ol, table, figure, blockquote, .callout, .mermaid");
    if (introduces && /[:：]\s*$/.test(p.textContent ?? "")) p.classList.add("od-lead");
  }
}

function isEmptyBlock(el: Element): boolean {
  return !el.textContent?.trim() && !el.querySelector("img, svg, input, hr, .od-check, .od-missing, [class^='od-block-']");
}

/** Une image seule sur sa ligne devient une figure ; une image au fil du texte (icône) reste en place. */
function isolateImage(img: HTMLImageElement): void {
  const parent = img.parentElement;
  if (!parent?.matches("p, li")) return;
  const neighbour = (direction: "previousSibling" | "nextSibling"): ChildNode | null => {
    let node = img[direction];
    while (node && (node.nodeType === Node.COMMENT_NODE || (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim()))) node = node[direction];
    return node;
  };
  const alone = (node: ChildNode | null) => node === null || (node instanceof Element && node.matches("br, img, figure, ul, ol, p"));
  const [before, after] = [neighbour("previousSibling"), neighbour("nextSibling")];
  if (!alone(before) || !alone(after)) return;

  if (before instanceof HTMLBRElement) before.remove();
  if (after instanceof HTMLBRElement) after.remove();
  const figure = document.createElement("figure");
  if (parent.tagName === "P") splitParagraph(parent, img, figure);
  else img.replaceWith(figure);
  figure.append(img);
  if (img.dataset.caption) figure.append(Object.assign(document.createElement("figcaption"), {textContent: img.dataset.caption}));
}

function indexHeadings(body: HTMLElement, noteId: string): NoteHeading[] {
  const elements = Array.from(body.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"));
  const headings: NoteHeading[] = [];
  // Une note dont les titres commencent en ## est mise en page comme si elle commençait en #.
  const top = Math.min(6, ...elements.filter(el => el.textContent?.trim()).map(el => Number(el.tagName[1])));

  for (const el of elements) {
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text) {
      el.remove();
      continue;
    }
    const level = Number(el.tagName[1]);
    // Le titre de la note occupe le premier niveau du document : les siens descendent d'un cran.
    const tag = document.createElement(`h${Math.min(6, level - top + 2)}`);
    tag.className = `od-h${level - top + 1}`;
    tag.append(...Array.from(el.childNodes));
    el.replaceWith(tag);
    // Les titres d'une note transcluse n'appartiennent pas à celle-ci : ni sommaire, ni signet.
    if (tag.closest(".od-embed")) continue;
    const id = tag.id = `${noteId}-h${headings.length}`;
    headings.push({id, level, text, keys: headingKeys(el.getAttribute("data-heading"), text)});
  }
  return headings;
}

/** Si la note s'ouvre sur un titre identique à son nom, il ne doit pas apparaître deux fois. */
function mergeTitle(note: RenderedNote): void {
  const first = note.body.firstElementChild;
  const heading = note.headings[0];
  if (!first || !heading || first.id !== heading.id || !sameTitle(heading.text, note.title)) return;
  first.remove();
  heading.id = note.id;
}

function trimRules(body: HTMLElement): void {
  for (const hr of Array.from(body.querySelectorAll("hr"))) {
    const next = hr.nextElementSibling;
    const atEdge = hr.parentElement === body && (!hr.previousElementSibling || !next);
    if (atEdge || next?.tagName === "HR" || (next && /^H[1-6]$/.test(next.tagName))) hr.remove();
  }
}

/** Transforme les liens Obsidian en liens internes du PDF. À appeler une fois toutes les notes rendues. */
export function resolveLinks(app: App, notes: RenderedNote[], showPages: boolean): void {
  const byPath = new Map(notes.map(note => [note.source.file.path, note]));

  for (const note of notes) {
    for (const link of Array.from(note.body.querySelectorAll<HTMLAnchorElement>("a"))) {
      const href = link.getAttribute("data-href") ?? link.getAttribute("href") ?? "";
      link.removeAttribute("target");
      link.removeAttribute("rel");

      if (link.classList.contains("tag")) {
        unwrap(link, "od-tag");
      } else if (link.classList.contains("footnote-link")) {
        link.setAttribute("href", link.getAttribute("href") ?? "");
      } else if (link.classList.contains("internal-link")) {
        const target = resolveTarget(app, byPath, note, href);
        if (!target) {
          unwrap(link);
          continue;
        }
        link.setAttribute("href", `#${target}`);
        link.className = "od-xref";
        if (showPages) link.after(pageRef(target));
      } else if (!/^(?:https?|mailto|tel|obsidian):/i.test(href)) {
        unwrap(link);
      }
    }
  }
}

function resolveTarget(app: App, byPath: Map<string, RenderedNote>, from: RenderedNote, href: string): string | null {
  const {path, subpath} = parseLinktext(href);
  const file = path ? app.metadataCache.getFirstLinkpathDest(path, from.source.file.path) : from.source.file;
  const note = file ? byPath.get(file.path) : undefined;
  if (!note) return null;
  const anchor = subpath.split("#").filter(Boolean).pop();
  if (!anchor) return note.id;
  if (anchor.startsWith("^")) return note.blocks.get(anchor.slice(1).toLowerCase()) ?? note.id;
  return note.headings[findHeading(note.headings, anchor)]?.id ?? note.id;
}

function pageRef(target: string): HTMLElement {
  const ref = document.createElement("span");
  ref.className = "od-pageref";
  ref.dataset.page = target;
  return ref;
}

function unwrap(link: Element, className = ""): void {
  const span = document.createElement("span");
  if (className) span.className = className;
  span.append(...Array.from(link.childNodes));
  link.replaceWith(span);
}
