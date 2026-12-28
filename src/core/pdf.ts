import {
  PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFOperator, PDFOperatorNames, PDFRef, PDFString,
  type PDFObject, type PDFPage,
} from "pdf-lib";
import type {DocumentInfo, RunningPage} from "./document";
import type {OutlineNode} from "./outline";

export interface Destination {
  /** Numéro de page, à partir de 1. */
  page: number;
  /** Ordonnée PDF (origine en bas de page). */
  y: number;
}

export interface FinishOptions {
  info: DocumentInfo;
  language: string;
  outline: OutlineNode[];
  destinations: Map<string, Destination>;
  overlay: Uint8Array | null;
  running: RunningPage[];
}

const CREATOR = "Obsidoc pour Obsidian";

export async function madeByObsidoc(bytes: ArrayBuffer): Promise<boolean> {
  try {
    return (await PDFDocument.load(bytes, {updateMetadata: false})).getCreator() === CREATOR;
  } catch {
    return false;
  }
}

export function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  return PDFDocument.load(bytes, {updateMetadata: false});
}

/** Lit les destinations nommées que Chromium crée pour chaque ancre visée par un lien. */
export function readDestinations(pdf: PDFDocument): Map<string, Destination> {
  const pages = new Map<string, number>(pdf.getPages().map((page, i) => [page.ref.toString(), i + 1]));
  const found = new Map<string, Destination>();

  const add = (name: string, value: PDFObject | undefined) => {
    let target = value instanceof PDFRef ? pdf.context.lookup(value) : value;
    if (target instanceof PDFDict) target = target.lookup(PDFName.of("D"));
    if (!(target instanceof PDFArray)) return;
    const page = pages.get(target.get(0)?.toString() ?? "");
    const y = target.size() > 3 ? target.lookup(3) : undefined;
    if (page !== undefined) found.set(name, {page, y: y instanceof PDFNumber ? y.asNumber() : 0});
  };

  const direct = pdf.catalog.lookup(PDFName.of("Dests"));
  if (direct instanceof PDFDict) {
    for (const [key, value] of direct.entries()) add(key.decodeText(), value);
  }

  const walk = (node: PDFObject | undefined) => {
    if (!(node instanceof PDFDict)) return;
    const names = node.lookup(PDFName.of("Names"));
    if (names instanceof PDFArray) {
      for (let i = 0; i + 1 < names.size(); i += 2) {
        const key = names.lookup(i);
        if (key instanceof PDFString || key instanceof PDFHexString) add(key.decodeText(), names.get(i + 1));
      }
    }
    const kids = node.lookup(PDFName.of("Kids"));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) walk(kids.lookup(i));
  };
  const nameTree = pdf.catalog.lookup(PDFName.of("Names"));
  if (nameTree instanceof PDFDict) walk(nameTree.lookup(PDFName.of("Dests")));

  return found;
}

function writeOutline(pdf: PDFDocument, nodes: OutlineNode[], destinations: Map<string, Destination>): void {
  const {context} = pdf;
  const pages = pdf.getPages();

  const build = (items: OutlineNode[], parent: PDFRef, depth: number): {first: PDFRef; last: PDFRef; visible: number} | null => {
    const usable = items.filter(item => destinations.has(item.target));
    const refs = usable.map(() => context.nextRef());
    const [first, last] = [refs[0], refs[refs.length - 1]];
    if (!first || !last) return null;

    let visible = usable.length;
    usable.forEach((item, i) => {
      const ref = refs[i];
      const dest = destinations.get(item.target);
      const page = dest && pages[dest.page - 1];
      if (!ref || !dest || !page) return;
      const dict = context.obj({
        Title: PDFHexString.fromText(item.title),
        Parent: parent,
        Dest: [page.ref, PDFName.of("XYZ"), PDFNumber.of(0), PDFNumber.of(Math.min(page.getHeight(), dest.y + 8)), PDFNull],
      });
      const [prev, next] = [refs[i - 1], refs[i + 1]];
      if (prev) dict.set(PDFName.of("Prev"), prev);
      if (next) dict.set(PDFName.of("Next"), next);
      const children = build(item.children, ref, depth + 1);
      if (children) {
        // Un document court s'ouvre avec ses signets dépliés ; sinon, seul le premier niveau est visible.
        const open = depth === 0 && nodes.length <= 2;
        dict.set(PDFName.of("First"), children.first);
        dict.set(PDFName.of("Last"), children.last);
        dict.set(PDFName.of("Count"), PDFNumber.of(open ? children.visible : -children.visible));
        if (open) visible += children.visible;
      }
      context.assign(ref, dict);
    });
    return {first, last, visible};
  };

  const root = context.nextRef();
  const tree = build(nodes, root, 0);
  if (!tree) return;
  context.assign(root, context.obj({Type: "Outlines", First: tree.first, Last: tree.last, Count: tree.visible}));
  pdf.catalog.set(PDFName.of("Outlines"), root);
  pdf.catalog.set(PDFName.of("PageMode"), PDFName.of("UseOutlines"));
}

/** Superpose les en-têtes et pieds de page, déclarés comme « artefacts » pour que les lecteurs d'écran les ignorent. */
async function applyOverlay(pdf: PDFDocument, overlay: Uint8Array, running: RunningPage[]): Promise<void> {
  const source = await loadPdf(overlay);
  const pages = pdf.getPages();
  const indexes = running.flatMap((page, i) => (page.header || page.footer) && i < source.getPageCount() ? [i] : []);
  const embedded = await pdf.embedPdf(source, indexes);
  indexes.forEach((index, i) => {
    const page: PDFPage | undefined = pages[index];
    const layer = embedded[i];
    if (!page || !layer) return;
    page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContent, [PDFName.of("Artifact")]));
    page.drawPage(layer, {x: 0, y: 0});
    page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent));
  });
}

export async function finishPdf(pdf: PDFDocument, options: FinishOptions): Promise<Uint8Array> {
  const {info} = options;
  if (options.overlay) await applyOverlay(pdf, options.overlay, options.running);
  writeOutline(pdf, options.outline, options.destinations);

  pdf.setTitle(info.title, {showInWindowTitleBar: true});
  if (info.author) pdf.setAuthor(info.author);
  if (info.subtitle) pdf.setSubject(info.subtitle);
  pdf.setCreator(CREATOR);
  pdf.setCreationDate(info.date);
  pdf.setModificationDate(info.date);
  pdf.setLanguage(options.language === "fr" ? "fr-FR" : "en");
  return pdf.save({useObjectStreams: true});
}
