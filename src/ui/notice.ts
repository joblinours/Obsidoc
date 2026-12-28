import {Notice} from "obsidian";
import type {ExportResult} from "../core/exporter";
import type {SavedFile} from "../core/save";

const NAMES = {pdf: "PDF", docx: "Document Word"};

export function showResult(saved: SavedFile[], result: ExportResult): void {
  const notice = new Notice("", 12_000);
  const el = notice.messageEl ?? (notice as any).noticeEl as HTMLElement;
  result.files.forEach((file, i) => {
    const target = saved[i];
    if (!target) return;
    const size = (file.bytes.length / 1024 / 1024).toLocaleString("fr-FR", {maximumFractionDigits: 1});
    const pages = file.pages === null ? "" : `${file.pages} page${file.pages > 1 ? "s" : ""}, `;
    el.createDiv({text: `${NAMES[file.format]} créé : ${pages}${size} Mo.`});
    el.createDiv({cls: "obsidoc-notice-path", text: target.label});
    const actions = el.createDiv({cls: "obsidoc-notice-actions"});
    actions.createEl("button", {text: "Ouvrir"}).addEventListener("click", target.open);
    actions.createEl("button", {text: "Afficher dans le dossier"}).addEventListener("click", target.reveal);
  });
  const count = result.warnings.length;
  if (!count) return;
  el.createDiv({cls: "obsidoc-notice-warnings", text: `${count} point${count > 1 ? "s" : ""} à vérifier, détaillé${count > 1 ? "s" : ""} dans la console.`});
  console.warn("Obsidoc :\n- " + result.warnings.join("\n- "));
}
