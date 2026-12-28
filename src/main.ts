import {Notice, Plugin, TAbstractFile, TFile, TFolder, type Menu} from "obsidian";
import {exportDocument, formatsOf} from "./core/exporter";
import {saveFiles} from "./core/save";
import {collectSources, type ExportTarget} from "./core/sources";
import {DEFAULT_SETTINGS, ObsidocSettingTab, type ObsidocSettings} from "./settings";
import {AUTHOR_KEYS, ExportModal, frontmatterText, SUBTITLE_KEYS} from "./ui/export-modal";
import {showResult} from "./ui/notice";

export default class ObsidocPlugin extends Plugin {
  settings: ObsidocSettings = DEFAULT_SETTINGS;
  private busy = false;

  async onload(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData() as Partial<ObsidocSettings> | null);
    this.addSettingTab(new ObsidocSettingTab(this.app, this));

    this.addRibbonIcon("file-output", "Exporter la note en PDF ou Word", () => {
      const file = this.activeNote();
      if (file) this.openModal(file);
      else new Notice("Ouvrez une note pour l'exporter.");
    });

    this.addCommand({
      id: "export-note",
      name: "Exporter la note en PDF ou Word",
      checkCallback: checking => this.withNote(checking, file => this.openModal(file)),
    });
    this.addCommand({
      id: "export-folder",
      name: "Exporter le dossier de la note en PDF ou Word",
      checkCallback: checking => this.withNote(checking, file => this.openModal(file.parent ?? file)),
    });
    this.addCommand({
      id: "export-note-quick",
      name: "Exporter la note avec les réglages par défaut",
      checkCallback: checking => this.withNote(checking, file => void this.quickExport(file)),
    });

    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => this.addMenuItem(menu, [file])));
    this.registerEvent(this.app.workspace.on("files-menu", (menu, files) => this.addMenuItem(menu, files)));
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private activeNote(): TFile | null {
    const file = this.app.workspace.getActiveFile();
    return file?.extension === "md" ? file : null;
  }

  private withNote(checking: boolean, run: (file: TFile) => void): boolean {
    const file = this.activeNote();
    if (file && !checking) run(file);
    return file !== null;
  }

  private addMenuItem(menu: Menu, selection: TAbstractFile[]): void {
    const notes = selection.filter((f): f is TFile => f instanceof TFile && f.extension === "md");
    const folders = selection.filter((f): f is TFolder => f instanceof TFolder);
    let target: ExportTarget | null = null;
    let title = "Exporter en PDF ou Word";
    if (selection.length === 1) {
      target = notes[0] ?? folders[0] ?? null;
      if (folders.length) title = "Exporter le dossier en PDF ou Word";
    } else if (notes.length) {
      target = notes;
      title = `Exporter ${notes.length} notes en PDF ou Word`;
    }
    if (!target) return;
    const chosen = target;
    menu.addItem(item => item.setTitle(title).setIcon("file-output").setSection("export").onClick(() => this.openModal(chosen)));
  }

  private openModal(target: ExportTarget): void {
    new ExportModal(this.app, target, this.settings).open();
  }

  private async quickExport(target: ExportTarget): Promise<void> {
    if (this.busy) {
      new Notice("Un export est déjà en cours.");
      return;
    }
    this.busy = true;
    const notice = new Notice("Export…", 0);
    try {
      const {settings} = this;
      const sources = await collectSources(this.app, target, settings);
      const result = await exportDocument(this.app, {
        sources,
        settings,
        title: sources.title,
        subtitle: frontmatterText(this.app, sources, SUBTITLE_KEYS),
        author: frontmatterText(this.app, sources, AUTHOR_KEYS) || settings.author,
      }, formatsOf(settings.output), (_, label) => notice.setMessage(`Export : ${label}`), new AbortController().signal);
      const saved = await saveFiles(this.app, target, sources.title, result.files, settings);
      if (saved) {
        showResult(saved, result);
        if (settings.openAfter) saved[0]?.open();
      }
    } catch (error) {
      console.error("Obsidoc", error);
      new Notice(`Échec de l'export : ${error instanceof Error ? error.message : String(error)}`, 10_000);
    } finally {
      this.busy = false;
      notice.hide();
    }
  }
}
