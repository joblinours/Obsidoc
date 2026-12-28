import {App, normalizePath, TFile, TFolder} from "obsidian";
import {readFile, writeFile} from "fs/promises";
import JSZip from "jszip";
import type {ObsidocSettings} from "../settings";
import {DOCX_AUTHOR_TAG} from "./docx";
import type {ExportedFile, FileFormat} from "./exporter";
import {isObsidocPdf} from "./pdf";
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

async function isObsidocDocx(bytes: ArrayBuffer): Promise<boolean> {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const properties = await zip.file("docProps/core.xml")?.async("string");
    // Word remplace ce nom dès que quelqu'un enregistre : un document retouché à la main n'est donc jamais écrasé.
    return properties?.includes(`<cp:lastModifiedBy>${DOCX_AUTHOR_TAG}</cp:lastModifiedBy>`) ?? false;
  } catch {
    return false;
  }
}

/** Un nouvel export remplace le précédent, mais jamais un fichier venu d'ailleurs ou modifié : celui-là garde son nom, l'export en prend un voisin. */
async function freePath(wanted: string, format: FileFormat, read: (path: string) => Promise<ArrayBuffer | null>): Promise<string> {
  const base = wanted.slice(0, -format.length - 1);
  for (let i = 1; ; i++) {
    const path = i === 1 ? wanted : `${base} (${i}).${format}`;
    const existing = await read(path);
    if (!existing || await (format === "pdf" ? isObsidocPdf : isObsidocDocx)(existing)) return path;
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const readDisk = async (path: string): Promise<ArrayBuffer | null> => {
  try {
    return toArrayBuffer(new Uint8Array(await readFile(path)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
};

const FILTERS: Record<FileFormat, {name: string; extensions: string[]}> = {
  pdf: {name: "PDF", extensions: ["pdf"]},
  docx: {name: "Document Word", extensions: ["docx"]},
};

/** Enregistre les fichiers selon les réglages. Renvoie null si l'utilisateur ferme la boîte de dialogue. */
export async function saveFiles(app: App, target: ExportTarget, title: string, files: ExportedFile[], settings: ObsidocSettings): Promise<SavedFile[] | null> {
  const {shell, remote} = (window as any).require("electron");
  const saved = (label: string, full: string): SavedFile => ({label, open: () => void shell.openPath(full), reveal: () => shell.showItemInFolder(full)});
  const name = safeFileName(title);
  const [main, ...others] = files;
  if (!main) return null;

  if (settings.destination === "ask") {
    const {canceled, filePath} = await remote.dialog.showSaveDialog({
      title: others.length ? "Enregistrer le PDF et le document Word" : main.format === "pdf" ? "Enregistrer le PDF" : "Enregistrer le document Word",
      defaultPath: `${name}.${main.format}`,
      filters: [FILTERS[main.format]],
    });
    if (canceled || !filePath) return null;
    await writeFile(filePath, main.bytes);
    const result = [saved(filePath, filePath)];
    // La boîte de dialogue n'a fait confirmer que le premier fichier.
    const base = filePath.replace(/\.[^./\\]+$/, "");
    for (const file of others) {
      const path = await freePath(`${base}.${file.format}`, file.format, readDisk);
      await writeFile(path, file.bytes);
      result.push(saved(path, path));
    }
    return result;
  }

  let folder: string;
  if (settings.destination === "beside") {
    const first = Array.isArray(target) ? target[0] : target;
    folder = first instanceof TFolder ? first.path : first?.parent?.path ?? "";
  } else {
    folder = settings.outputFolder;
  }
  const {vault} = app;
  const dir = folder === "/" || !folder ? "" : normalizePath(folder);
  if (dir && !(await vault.adapter.exists(dir))) await vault.createFolder(dir);

  const result: SavedFile[] = [];
  for (const file of files) {
    const wanted = `${dir ? `${dir}/` : ""}${name}.${file.format}`;
    const path = await freePath(wanted, file.format, async p => await vault.adapter.exists(p) ? vault.adapter.readBinary(p) : null);
    const existing = vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) await vault.modifyBinary(existing, toArrayBuffer(file.bytes));
    else await vault.createBinary(path, toArrayBuffer(file.bytes));
    result.push(saved(path, (vault.adapter as any).getFullPath(path)));
  }
  return result;
}
