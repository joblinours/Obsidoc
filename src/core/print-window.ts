import {writeFile} from "fs/promises";
import {join} from "path";
import type {Geometry} from "./geometry";

export interface FitOptions {
  pageHeight: number;
}

/**
 * Exécutée dans la fenêtre d'impression (sérialisée avec toString : elle ne doit rien utiliser d'extérieur).
 * Attend polices et images, ajuste ce qui dépasse de la page, puis décide bloc par bloc de ce qui peut être coupé.
 */
async function fitDocument({pageHeight}: FitOptions): Promise<string[]> {
  const broken: string[] = [];
  await Promise.all(Array.from(document.images, async img => {
    try {
      await img.decode();
    } catch {
      broken.push(decodeURIComponent(img.src.split("/").pop() ?? ""));
      const note = document.createElement("span");
      note.className = "od-missing";
      note.textContent = `Image illisible : ${img.alt || broken[broken.length - 1]}`;
      img.replaceWith(note);
    }
  }));
  await document.fonts.ready;
  await Promise.all(Array.from(document.fonts, font => font.family.startsWith("OD ") ? font.load().catch(() => undefined) : undefined));

  const fontSize = (el: Element) => Number.parseFloat(getComputedStyle(el).fontSize);

  // Code : un léger rétrécissement vaut mieux qu'un retour à la ligne ; un schéma en caractères ne doit jamais être replié.
  for (const pre of Array.from(document.querySelectorAll<HTMLElement>("pre.od-code"))) {
    const drawing = /[\u2500-\u259F]/.test(pre.textContent ?? "") || /^\s*[+|].*[-+|]\s*$/m.test(pre.textContent ?? "");
    if (drawing) pre.classList.add("is-drawing");
    pre.style.whiteSpace = "pre";
    pre.style.overflowWrap = "normal";
    const ratio = pre.clientWidth / pre.scrollWidth;
    if (ratio < 1) {
      if (ratio >= (drawing ? 0.5 : 0.9)) {
        pre.style.fontSize = `${fontSize(pre) * ratio * 0.985}px`;
      } else {
        pre.style.whiteSpace = "";
        pre.style.overflowWrap = "";
      }
    }
  }

  // Tableaux trop larges : on réduit le corps du texte, puis on autorise la césure des mots.
  for (const table of Array.from(document.querySelectorAll<HTMLElement>("table"))) {
    const available = table.parentElement?.clientWidth ?? 0;
    let size = fontSize(table);
    const smallest = size * 0.72;
    while (table.offsetWidth > available + 1 && size > smallest) {
      size *= 0.94;
      table.style.fontSize = `${size}px`;
    }
    if (table.offsetWidth > available + 1) {
      table.style.overflowWrap = "anywhere";
      table.style.width = "100%";
    }
  }

  // Un sommaire qui déborde de quelques lignes laisserait une page presque vide : on le resserre légèrement.
  const toc = document.querySelector<HTMLElement>(".od-toc:not(.is-inline)");
  if (toc) {
    const start = toc.offsetTop - (document.querySelector("main")?.offsetTop ?? 0);
    const pages = () => (start + toc.offsetHeight) / (pageHeight * 0.97);
    const before = pages();
    const wanted = Math.floor(before);
    if (wanted >= 1 && before - wanted < 0.2) {
      let scale = 1;
      while (pages() > wanted && scale > 0.8) toc.style.setProperty("--toc-scale", String(scale -= 0.02));
      if (pages() > wanted) toc.style.removeProperty("--toc-scale");
    }
  }

  // Blocs courts : jamais coupés. Blocs longs : coupés proprement plutôt que de laisser une demi-page blanche.
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("pre, table, blockquote, .callout, .od-embed, li, p"))) {
    const height = el.offsetHeight;
    const limit = el.matches("li, p") ? 0.12 : el.matches("table") ? 0.3 : 0.4;
    if (height > 0 && height <= pageHeight * limit) el.classList.add("od-keep");
  }
  for (const row of Array.from(document.querySelectorAll<HTMLElement>("tr"))) {
    if (row.offsetHeight > pageHeight * 0.5) row.classList.add("od-splittable");
  }
  return broken;
}

function writePages({pages, reference}: {pages: Record<string, number>; reference: string}): void {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-page]"))) {
    const page = pages[el.dataset.page ?? ""];
    const text = page === undefined ? "" : String(page);
    el.textContent = text && el.classList.contains("od-pageref") ? ` ${reference.replace("%", text)}` : text;
  }
}

/** Fenêtre Chromium invisible, isolée et sans accès à Node, qui met en page le document et l'imprime en PDF. */
export class PrintWindow {
  private constructor(private readonly win: any, private readonly workDir: string, private readonly geometry: Geometry) {}

  static open(workDir: string, geometry: Geometry): PrintWindow {
    const remote = (window as any).require?.("electron")?.remote ?? (window as any).electron?.remote;
    if (!remote?.BrowserWindow) throw new Error("Cette version d'Obsidian ne permet pas d'ouvrir une fenêtre d'impression.");
    const win = new remote.BrowserWindow({
      show: false,
      width: 1000,
      height: 1400,
      webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false},
    });
    return new PrintWindow(win, workDir, geometry);
  }

  async load(html: string, name: string): Promise<void> {
    const path = join(this.workDir, name);
    await writeFile(path, html, "utf8");
    await this.win.loadFile(path);
  }

  /** Renvoie les images que le navigateur n'a pas su lire. */
  async fit(): Promise<string[]> {
    return this.run(fitDocument, {pageHeight: this.geometry.contentHeight});
  }

  /** Inscrit les numéros de page ; `reference` est le modèle des renvois dans le texte, par exemple « (p. %) ». */
  async setPages(pages: Record<string, number>, reference: string): Promise<void> {
    await this.run(writePages, {pages, reference});
  }

  async print(tagged: boolean): Promise<Uint8Array> {
    const data = await this.win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      generateTaggedPDF: tagged,
      margins: {top: 0, bottom: 0, left: 0, right: 0},
    });
    return new Uint8Array(data);
  }

  close(): void {
    if (!this.win.isDestroyed()) this.win.destroy();
  }

  private run<A, R>(fn: (arg: A) => R, arg: A): Promise<Awaited<R>> {
    return this.win.webContents.executeJavaScript(`(${fn.toString()})(${JSON.stringify(arg)})`);
  }
}
