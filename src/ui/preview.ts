import {loadPdfJs} from "obsidian";

/** Aperçu paginé du PDF final. Les pages sont dessinées à mesure qu'elles deviennent visibles. */
export class PdfPreview {
  private document: any = null;
  private observer: IntersectionObserver | null = null;
  private generation = 0;

  constructor(private readonly container: HTMLElement) {}

  async show(bytes: Uint8Array): Promise<void> {
    this.clear();
    const generation = this.generation;
    const pdfjs = await loadPdfJs();
    // pdf.js transfère le tampon à son worker : on lui donne une copie.
    const document = await pdfjs.getDocument({data: bytes.slice(), isEvalSupported: false}).promise;
    if (generation !== this.generation) {
      void document.destroy();
      return;
    }
    this.document = document;
    const pending = new Map<Element, number>();
    this.observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const page = pending.get(entry.target);
        if (!entry.isIntersecting || page === undefined) continue;
        pending.delete(entry.target);
        this.observer?.unobserve(entry.target);
        void this.draw(entry.target as HTMLElement, page).catch(error => console.error("Obsidoc : aperçu", error));
      }
    }, {root: this.container, rootMargin: "600px"});

    const first = (await document.getPage(1)).getViewport({scale: 1});
    for (let page = 1; page <= document.numPages; page++) {
      const sheet = this.container.createDiv({cls: "obsidoc-sheet"});
      sheet.style.aspectRatio = `${first.width} / ${first.height}`;
      pending.set(sheet, page);
      this.observer.observe(sheet);
    }
  }

  clear(): void {
    this.generation++;
    this.observer?.disconnect();
    this.observer = null;
    void this.document?.destroy();
    this.document = null;
    this.container.empty();
    this.container.scrollTop = 0;
  }

  private async draw(sheet: HTMLElement, number: number): Promise<void> {
    const page = await this.document.getPage(number);
    const base = page.getViewport({scale: 1});
    const scale = (sheet.clientWidth / base.width) * Math.min(2, window.devicePixelRatio || 1);
    const viewport = page.getViewport({scale: Math.max(scale, 1)});
    const canvas = sheet.createEl("canvas");
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({canvas, canvasContext: canvas.getContext("2d"), viewport}).promise;
  }
}
