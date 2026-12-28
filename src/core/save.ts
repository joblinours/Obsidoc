import {App, normalizePath, TFile, TFolder} from "obsidian";
import {writeFile} from "fs/promises";
import type {ObsidocSettings} from "../settings";
import {madeByObsidoc} from "./pdf";
import type {ExportTarget} from "./sources";

export interface SavedFile {
  /** Chemin affichable. */
  label: string;
  open: () => void;
  reveal: () => void;
}

export function safeFileName(title: string): string {
  return title.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, "-").replace(/\s+/g, " ").replace(/^\.+|[. ]+$/g, "").trim().slice(0, 150) || "document";
}

/** Un nouvel export remplace le précédent, mais jamais un PDF qui vient d'ailleurs : celui-là est conservé, sous un nom voisin. */
async function freePath(app: App, wanted: string): Promise<string> {
  const base = wanted.replace(/\.pdf$/, "");
  for (let i = 1; ; i++) {
    const path = i === 1 ? wanted : `${base} (${i}).pdf`;
    const existing = app.vault.getAbstractFileByPath(path);
    if (!existing && !(await app.vault.adapter.exists(path))) return path;
    if (existing instanceof TFile && await madeByObsidoc(await app.vault.readBinary(existing))) return path;
  }
}

function electron(): any {
  return (window as any).require("electron");
}

/** Enregistre le PDF selon les réglages. Renvoie null si l'utilisateur ferme la boîte de dialogue. */
export async function savePdf(app: App, target: ExportTarget, title: string, bytes: Uint8Array, settings: ObsidocSettings): Promise<SavedFile | null> {
  const name = `${safeFileName(title)}.pdf`;
  const {shell, remote} = electron();
  const adapter = app.vault.adapter as any;

  if (settings.destination === "ask") {
    const {canceled, filePath} = await remote.dialog.showSaveDialog({
      title: "Enregistrer le PDF",
      defaultPath: name,
      filters: [{name: "PDF", extensions: ["pdf"]}],
    });
    if (canceled || !filePath) return null;
    await writeFile(filePath, bytes);
    return {label: filePath, open: () => void shell.openPath(filePath), reveal: () => shell.showItemInFolder(filePath)};
  }

  let folder: string;
  if (settings.destination === "beside") {
    const first = Array.isArray(target) ? target[0] : target;
    folder = first instanceof TFolder ? first.path : first?.parent?.path ?? "";
  } else {
    folder = settings.outputFolder;
  }
  const dir = folder === "/" || !folder ? "" : normalizePath(folder);
  if (dir && !(await app.vault.adapter.exists(dir))) await app.vault.createFolder(dir);
  const path = await freePath(app, dir ? `${dir}/${name}` : name);
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) await app.vault.modifyBinary(existing, data);
  else await app.vault.createBinary(path, data);

  const full: string = adapter.getFullPath(path);
  return {label: path, open: () => void shell.openPath(full), reveal: () => shell.showItemInFolder(full)};
}
