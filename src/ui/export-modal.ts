import {App, Modal, Notice, Setting, type ButtonComponent} from "obsidian";
import {exportDocument, formatsOf, type ExportResult, type FileFormat} from "../core/exporter";
import {saveFiles} from "../core/save";
import {collectSources, type ExportTarget, type SourceSet} from "../core/sources";
import {OUTPUT_LABELS, PAGE_LABELS, STYLE_LABELS, type ObsidocSettings, type Output, type PageSize, type StylePreset, type Tri} from "../settings";
import {showResult} from "./notice";
import {PdfPreview} from "./preview";

export function frontmatterText(app: App, sources: SourceSet, keys: string[]): string {
  const file = sources.kind === "note" ? sources.notes[0]?.file : sources.mainToc?.file;
  const properties = file && app.metadataCache.getFileCache(file)?.frontmatter;
  for (const key of keys) {
    const value: unknown = properties?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value) && value.length) return value.join(", ");
  }
  return "";
}

export const AUTHOR_KEYS = ["author", "authors", "auteur", "auteurs"];
export const SUBTITLE_KEYS = ["subtitle", "sous-titre"];

/** Fenêtre d'export : options à gauche, aperçu du vrai PDF à droite. */
export class ExportModal extends Modal {
  private readonly settings: ObsidocSettings;
  private sources!: SourceSet;
  private readonly unchecked = new Set<string>();
  private title = "";
  private subtitle = "";
  private author = "";

  private result: ExportResult | null = null;
  private job: AbortController | null = null;
  private preview!: PdfPreview;
  private emptyEl!: HTMLElement;
  private progressEl!: HTMLElement;
  private barEl!: HTMLProgressElement;
  private statusEl!: HTMLElement;
  private warningsEl!: HTMLElement;
  private previewButton!: ButtonComponent;
  private exportButton!: ButtonComponent;

  constructor(app: App, private readonly target: ExportTarget, settings: ObsidocSettings) {
    super(app);
    this.settings = {...settings};
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("obsidoc-modal");
    this.setTitle("Exporter");
    try {
      this.sources = await collectSources(this.app, this.target, this.settings);
    } catch (error) {
      console.error("Obsidoc", error);
      this.contentEl.setText("Impossible de lire les notes à exporter. Le détail est dans la console.");
      return;
    }
    if (!this.sources.notes.length) {
      this.contentEl.setText("Aucune note à exporter : le dossier est vide, ou ses notes sont vides ou exclues.");
      return;
    }
    this.title = this.sources.title;
    this.subtitle = frontmatterText(this.app, this.sources, SUBTITLE_KEYS);
    this.author = frontmatterText(this.app, this.sources, AUTHOR_KEYS) || this.settings.author;
    this.build();
  }

  onClose(): void {
    this.job?.abort();
    this.preview?.clear();
    this.contentEl.empty();
  }

  private build(): void {
    const layout = this.contentEl.createDiv({cls: "obsidoc-layout"});
    const side = layout.createDiv({cls: "obsidoc-side"});
    const form = side.createDiv({cls: "obsidoc-form"});
    const stage = layout.createDiv({cls: "obsidoc-stage"});
    this.emptyEl = stage.createDiv({cls: "obsidoc-stage-empty"});
    this.emptyEl.createEl("p", {text: this.summary()});
    this.preview = new PdfPreview(stage.createDiv({cls: "obsidoc-pages"}));

    const {settings} = this;
    new Setting(form).setName("Fichier").addDropdown(d => d.addOptions(OUTPUT_LABELS).setValue(settings.output).onChange(v => this.change(() => {
      settings.output = v as Output;
      this.emptyEl.querySelector("p")?.setText(this.summary());
    })));
    new Setting(form).setName("Titre").addText(t => t.setValue(this.title).onChange(v => this.change(() => { this.title = v.trim() || this.sources.title; })));
    new Setting(form).setName("Sous-titre").addText(t => t.setValue(this.subtitle).onChange(v => this.change(() => { this.subtitle = v.trim(); })));
    new Setting(form).setName("Auteur").addText(t => t.setValue(this.author).onChange(v => this.change(() => { this.author = v.trim(); })));
    new Setting(form).setName("Mention").addText(t => t.setPlaceholder("Confidentiel").setValue(settings.mention).onChange(v => this.change(() => { settings.mention = v.trim(); })));
    new Setting(form).setName("Style").addDropdown(d => d.addOptions(STYLE_LABELS).setValue(settings.style).onChange(v => this.change(() => { settings.style = v as StylePreset; })));
    new Setting(form).setName("Couleur").addColorPicker(c => c.setValue(settings.accent).onChange(v => this.change(() => { settings.accent = v; })));
    new Setting(form).setName("Page")
      .addDropdown(d => d.addOptions(PAGE_LABELS).setValue(settings.pageSize).onChange(v => this.change(() => { settings.pageSize = v as PageSize; })))
      .addDropdown(d => d.addOptions({portrait: "Portrait", landscape: "Paysage"}).setValue(settings.landscape ? "landscape" : "portrait").onChange(v => this.change(() => { settings.landscape = v === "landscape"; })));
    this.triState(form, "Couverture", "cover");
    this.triState(form, "Table des matières", "toc");
    if (this.sources.mainToc) {
      form.createDiv({cls: "obsidoc-hint", text: `Reprise de la note ToC-Maker « ${this.sources.mainToc.file.basename} ».`});
    }
    if (this.sources.kind === "collection") this.noteList(form);

    this.warningsEl = side.createDiv({cls: "obsidoc-warnings"});
    this.renderWarnings(this.sources.warnings);

    this.progressEl = side.createDiv({cls: "obsidoc-progress"});
    this.barEl = this.progressEl.createEl("progress", {attr: {max: "1", value: "0"}});
    this.statusEl = this.progressEl.createDiv();
    this.progressEl.hide();

    new Setting(side).setClass("obsidoc-actions")
      .addButton(b => { this.previewButton = b.setButtonText("Aperçu").onClick(() => void (this.job ? this.job.abort() : this.showPreview())); })
      .addButton(b => { this.exportButton = b.setButtonText("Exporter").setCta().onClick(() => void this.export()); });
  }

  private triState(form: HTMLElement, name: string, key: "cover" | "toc"): void {
    new Setting(form).setName(name).addDropdown(d => d
      .addOptions({auto: "Automatique", always: "Oui", never: "Non"})
      .setValue(this.settings[key])
      .onChange(v => this.change(() => { this.settings[key] = v as Tri; })));
  }

  private noteList(form: HTMLElement): void {
    const details = form.createEl("details", {cls: "obsidoc-notes"});
    const summary = details.createEl("summary");
    const update = () => summary.setText(`Notes incluses (${this.sources.notes.length - this.unchecked.size} sur ${this.sources.notes.length})`);
    update();
    for (const note of this.sources.notes) {
      const label = details.createEl("label");
      const box = label.createEl("input", {type: "checkbox"});
      box.checked = true;
      label.createSpan({text: note.file.basename});
      if (note.group) label.createSpan({cls: "obsidoc-folder", text: note.group});
      box.addEventListener("change", () => this.change(() => {
        if (box.checked) this.unchecked.delete(note.file.path);
        else this.unchecked.add(note.file.path);
        update();
      }));
    }
  }

  private summary(): string {
    const n = this.sources.notes.length;
    const intro = n > 1 ? `${n} notes à assembler. ` : "";
    const word = this.settings.output === "pdf" ? "" : " Il montre la version PDF : dans Word, les polices et les coupures de page diffèrent un peu.";
    return `${intro}Cliquez sur « Aperçu » pour voir le document avant de l'enregistrer.${word}`;
  }

  /** Toute modification périme l'aperçu : le PDF enregistré correspond toujours aux options affichées. */
  private change(apply: () => void): void {
    apply();
    this.job?.abort();
    this.result = null;
    this.preview.clear();
    this.emptyEl.show();
  }

  /** Produit les formats demandés, en gardant ceux que l'aperçu a déjà créés. */
  private async generate(formats: FileFormat[]): Promise<ExportResult | null> {
    const ready = this.result?.files ?? [];
    const missing = formats.filter(format => !ready.some(file => file.format === format));
    if (this.result && !missing.length) return this.result;
    const notes = this.sources.notes.filter(note => !this.unchecked.has(note.file.path));
    if (!notes.length) {
      new Notice("Sélectionnez au moins une note.");
      return null;
    }
    const job = this.job = new AbortController();
    this.previewButton.setButtonText("Annuler");
    this.exportButton.setDisabled(true);
    this.progressEl.show();
    try {
      const result = await exportDocument(this.app, {
        sources: {...this.sources, notes},
        settings: {...this.settings},
        title: this.title,
        subtitle: this.subtitle,
        author: this.author,
      }, missing, (ratio, label) => {
        this.barEl.value = ratio;
        this.statusEl.setText(label);
      }, job.signal);
      if (job.signal.aborted) return null;
      this.result = {files: [...ready, ...result.files], warnings: [...new Set([...(this.result?.warnings ?? []), ...result.warnings])]};
      this.renderWarnings(this.result.warnings);
      return this.result;
    } catch (error) {
      if (!job.signal.aborted) {
        console.error("Obsidoc", error);
        new Notice(`Échec de l'export : ${error instanceof Error ? error.message : String(error)}`, 10_000);
      }
      return null;
    } finally {
      this.job = null;
      this.previewButton.setButtonText("Aperçu");
      this.exportButton.setDisabled(false);
      this.progressEl.hide();
    }
  }

  private async showPreview(): Promise<void> {
    const pdf = (await this.generate(["pdf"]))?.files.find(file => file.format === "pdf");
    if (!pdf) return;
    this.emptyEl.hide();
    await this.preview.show(pdf.bytes);
  }

  private async export(): Promise<void> {
    const formats = formatsOf(this.settings.output);
    const generated = await this.generate(formats);
    if (!generated) return;
    const result = {...generated, files: formats.flatMap(format => generated.files.filter(file => file.format === format))};
    try {
      const saved = await saveFiles(this.app, this.target, this.title, result.files, this.settings);
      if (!saved) return;
      showResult(saved, result);
      if (this.settings.openAfter) saved[0]?.open();
      this.close();
    } catch (error) {
      console.error("Obsidoc", error);
      new Notice(`Impossible d'enregistrer le fichier : ${error instanceof Error ? error.message : String(error)}`, 10_000);
    }
  }

  private renderWarnings(warnings: string[]): void {
    this.warningsEl.empty();
    this.warningsEl.toggle(warnings.length > 0);
    if (!warnings.length) return;
    const details = this.warningsEl.createEl("details");
    details.createEl("summary", {text: warnings.length > 1 ? `${warnings.length} points à vérifier` : "1 point à vérifier"});
    const list = details.createEl("ul");
    for (const warning of warnings) list.createEl("li", {text: warning});
  }
}
