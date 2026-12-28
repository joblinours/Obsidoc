import {Notice} from "obsidian";
import type {ExportResult} from "../core/exporter";
import type {SavedFile} from "../core/save";

export function showResult(saved: SavedFile, result: ExportResult): void {
  const notice = new Notice("", 12_000);
  const el = notice.messageEl ?? (notice as any).noticeEl as HTMLElement;
  const size = (result.bytes.length / 1024 / 1024).toLocaleString("fr-FR", {maximumFractionDigits: 1});
  const count = result.warnings.length;
  el.createDiv({text: `PDF créé : ${result.pages} page${result.pages > 1 ? "s" : ""}, ${size} Mo.`});
  el.createDiv({cls: "obsidoc-notice-path", text: saved.label});
  if (count) el.createDiv({text: `${count} point${count > 1 ? "s" : ""} à vérifier, détaillé${count > 1 ? "s" : ""} dans la console.`});
  if (count) console.warn("Obsidoc :\n- " + result.warnings.join("\n- "));
  const actions = el.createDiv({cls: "obsidoc-notice-actions"});
  actions.createEl("button", {text: "Ouvrir"}).addEventListener("click", saved.open);
  actions.createEl("button", {text: "Afficher dans le dossier"}).addEventListener("click", saved.reveal);
}
