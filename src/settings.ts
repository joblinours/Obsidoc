import {App, PluginSettingTab, Setting} from "obsidian";
import type ObsidocPlugin from "./main";

export type PageSize = "A4" | "A5" | "Letter" | "Legal";
export type StylePreset = "modern" | "classic" | "compact";
export type Tri = "auto" | "always" | "never";
export type DocLanguage = "fr" | "en";

export type Output = "pdf" | "docx" | "both";

export interface ObsidocSettings {
  output: Output;
  // Identité du document
  author: string;
  mention: string;
  logoPath: string;
  language: DocLanguage;
  // Mise en page
  style: StylePreset;
  accent: string;
  pageSize: PageSize;
  landscape: boolean;
  cover: Tri;
  headerFooter: boolean;
  chapterPageBreak: boolean;
  codeLanguage: boolean;
  customCssPath: string;
  // Table des matières
  toc: Tri;
  tocDepth: number;
  tocExpand: boolean;
  linkPageNumbers: boolean;
  // Dossiers
  skipEmpty: boolean;
  excludePatterns: string;
  // Enregistrement
  destination: "ask" | "beside" | "folder";
  outputFolder: string;
  openAfter: boolean;
}

export const DEFAULT_SETTINGS: ObsidocSettings = {
  output: "pdf",
  author: "",
  mention: "",
  logoPath: "",
  language: "fr",
  style: "modern",
  accent: "#0f766e",
  pageSize: "A4",
  landscape: false,
  cover: "auto",
  headerFooter: true,
  chapterPageBreak: true,
  codeLanguage: true,
  customCssPath: "",
  toc: "auto",
  tocDepth: 3,
  tocExpand: true,
  linkPageNumbers: false,
  skipEmpty: true,
  excludePatterns: "",
  destination: "ask",
  outputFolder: "Exports PDF",
  openAfter: true,
};

export const STYLE_LABELS: Record<StylePreset, string> = {
  modern: "Moderne (Inter)",
  classic: "Classique (Source Serif)",
  compact: "Compact (dense, pour imprimer)",
};

export const OUTPUT_LABELS: Record<Output, string> = {
  pdf: "PDF",
  docx: "Word (.docx)",
  both: "PDF et Word",
};

export const PAGE_LABELS: Record<PageSize, string> = {
  A4: "A4",
  A5: "A5",
  Letter: "Letter (US)",
  Legal: "Legal (US)",
};

type Keys<T> = {[K in keyof ObsidocSettings]: ObsidocSettings[K] extends T ? K : never}[keyof ObsidocSettings];

export class ObsidocSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: ObsidocPlugin) {
    super(app, plugin);
  }

  display(): void {
    const {containerEl} = this;
    containerEl.empty();

    new Setting(containerEl).setName("Document").setHeading();
    this.choice("output", "Fichier produit", "Modifiable à chaque export.", OUTPUT_LABELS);
    this.text("author", "Auteur", "Affiché sur la couverture et dans les métadonnées du fichier. Une propriété « author » ou « auteur » dans la note est prioritaire.");
    this.text("mention", "Mention", "Affichée sur la couverture et en pied de page. Exemple : Confidentiel, TLP:AMBER.");
    this.text("logoPath", "Logo de couverture", "Chemin d'une image du coffre.", "Images/logo.png");
    this.choice("language", "Langue du document", "Libellés ajoutés par le plugin (« Table des matières », date…).", {fr: "Français", en: "English"});

    new Setting(containerEl).setName("Mise en page").setHeading();
    this.choice("style", "Style", "", STYLE_LABELS);
    new Setting(containerEl)
      .setName("Couleur d'accent")
      .setDesc("Assombrie automatiquement si elle est trop claire pour être lue sur papier.")
      .addColorPicker(picker => picker
        .setValue(this.plugin.settings.accent)
        .onChange(value => this.save("accent", value)));
    this.choice("pageSize", "Format", "", PAGE_LABELS);
    this.toggle("landscape", "Paysage", "");
    this.choice("cover", "Page de couverture", "Automatique : pour un dossier ou plusieurs notes, pas pour une note seule.", {auto: "Automatique", always: "Toujours", never: "Jamais"});
    this.toggle("headerFooter", "En-têtes et pieds de page", "Titre du document, chapitre courant et numéro de page.");
    this.toggle("chapterPageBreak", "Nouvelle page à chaque note", "Désactivé, les notes d'un dossier s'enchaînent.");
    this.toggle("codeLanguage", "Langage des blocs de code", "Affiche « bash », « python »… au-dessus du code.");
    this.text("customCssPath", "Feuille de style personnelle", "Chemin d'un fichier .css du coffre, appliqué après le style choisi. PDF uniquement.", "Modèles/pdf.css");

    new Setting(containerEl).setName("Table des matières").setHeading();
    this.choice("toc", "Table des matières", "Automatique : reprend la note de ToC-Maker si elle existe, sinon en génère une pour les dossiers et les notes longues.", {auto: "Automatique", always: "Toujours", never: "Jamais"});
    new Setting(containerEl)
      .setName("Profondeur de la table générée")
      .setDesc("Niveaux de titres listés lorsqu'il n'y a pas de note ToC-Maker. Une note ToC-Maker garde sa propre profondeur.")
      .addSlider(slider => slider
        .setLimits(1, 6, 1)
        .setValue(this.plugin.settings.tocDepth)
        .setDynamicTooltip()
        .onChange(value => this.save("tocDepth", value)));
    this.toggle("tocExpand", "Suivre une note ToC-Maker", "Exporter une note de table des matières seule inclut aussi les notes qu'elle liste.");
    this.toggle("linkPageNumbers", "Numéros de page dans les liens internes", "Ajoute « (p. 12) » après chaque lien vers une autre partie du document, utile une fois imprimé.");

    new Setting(containerEl).setName("Dossiers").setHeading();
    this.toggle("skipEmpty", "Ignorer les notes vides", "Évite les pages ne contenant qu'un titre.");
    this.text("excludePatterns", "Exclure", "Morceaux de chemin séparés par des virgules. Une note avec la propriété « pdf: false » est aussi exclue.", "Templates, brouillon");

    new Setting(containerEl).setName("Enregistrement").setHeading();
    this.choice("destination", "Emplacement", "", {ask: "Demander à chaque export", beside: "À côté de la note ou du dossier", folder: "Dossier du coffre"}, () => this.display());
    if (this.plugin.settings.destination === "folder") {
      this.text("outputFolder", "Dossier d'export", "Créé s'il n'existe pas.");
    }
    this.toggle("openAfter", "Ouvrir le fichier après l'export", "");
  }

  private async save<K extends keyof ObsidocSettings>(key: K, value: ObsidocSettings[K]): Promise<void> {
    this.plugin.settings[key] = value;
    await this.plugin.saveSettings();
  }

  private text(key: Exclude<Keys<string>, "output" | "language" | "style" | "pageSize" | "cover" | "toc" | "destination">, name: string, desc: string, placeholder = ""): void {
    new Setting(this.containerEl).setName(name).setDesc(desc).addText(text => text
      .setPlaceholder(placeholder)
      .setValue(this.plugin.settings[key])
      .onChange(value => this.save(key, value.trim())));
  }

  private toggle(key: Keys<boolean>, name: string, desc: string): void {
    new Setting(this.containerEl).setName(name).setDesc(desc).addToggle(toggle => toggle
      .setValue(this.plugin.settings[key])
      .onChange(value => this.save(key, value)));
  }

  private choice<K extends "output" | "language" | "style" | "pageSize" | "cover" | "toc" | "destination">(
    key: K, name: string, desc: string, options: Record<ObsidocSettings[K], string>, after?: () => void,
  ): void {
    new Setting(this.containerEl).setName(name).setDesc(desc).addDropdown(drop => drop
      .addOptions(options)
      .setValue(this.plugin.settings[key])
      .onChange(async value => {
        await this.save(key, value as ObsidocSettings[K]);
        after?.();
      }));
  }
}
