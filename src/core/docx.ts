import {
  AlignmentType, Bookmark, BorderStyle, Document, ExternalHyperlink, Footer, FootnoteReferenceRun, Header, HeadingLevel, ImageRun,
  InternalHyperlink, LeaderType, LevelFormat, LineRuleType, Packer, PageNumber, PageOrientation, PageReference, Paragraph, ShadingType,
  SimpleField, Tab, Table, TableCell, TableLayoutType, TableRow, TabStopType, TextRun, VerticalAlignTable, WidthType,
  type EstimatedPageNumbers, type IBorderOptions, type IParagraphOptions, type IRunOptions, type ISectionOptions, type ParagraphChild,
} from "docx";
import {estimatePageNumbers} from "docx/layout";
import {latexToMath, Math as MathInline, MathParagraph} from "docx/math";
import {parseColor, readableOnWhite} from "./color";
import {formatDate, TOC_TITLES, type DocumentParts} from "./document";
import {loadWordImage, rasterizeSvg, type WordImage} from "./docx-media";
import type {TocRow} from "./outline";
import type {RenderedNote} from "./render";
import {bookmarkName, codeSize, columnWidths, splitSymbols} from "./word-layout";

export const DOCX_AUTHOR_TAG = "Obsidoc pour Obsidian";

const TWIP_PER_PX = 15;
const TWIP_PER_MM = 1440 / 25.4;
const LIST_STEP = 360;
const INK = "1C2430";
const SOFT = "4B5563";
const FAINT = "6B7280";
const LINE = "D7DCE2";

type Mutable<T> = {-readonly [K in keyof T]: T[K]};
type ParagraphDraft = Mutable<Omit<IParagraphOptions, "children" | "text">> & {children: ParagraphChild[]};
type RunFormat = Mutable<Omit<IRunOptions, "children" | "text">>;

/** Les blocs restent des brouillons jusqu'à la fin, pour ajuster espacements et enchaînements selon leurs voisins. */
type Block =
  | {kind: "paragraph"; draft: ParagraphDraft; tight?: boolean; box?: "start" | "end" | "both"}
  | {kind: "table"; build: (indent: number) => Table; indent: number};

interface Context {
  /** Retrait gauche et largeur disponible, en twips. */
  indent: number;
  width: number;
  /** Trait vertical des citations et des notes transcluses. */
  bar?: string;
  color?: string;
  /** Profondeur de liste, -1 hors liste. */
  depth: number;
}

interface Look {
  font: string;
  size: number;
  code: number;
  line: number;
  after: number;
}

const LOOKS: Record<DocumentParts["settings"]["style"], Look> = {
  modern: {font: "Calibri", size: 22, code: 18, line: 276, after: 140},
  classic: {font: "Cambria", size: 22, code: 18, line: 276, after: 140},
  compact: {font: "Calibri", size: 19, code: 16, line: 252, after: 100},
};
const CODE_FONT = "Consolas";
const SYMBOL_FONT = "Cambria";

/** Couleurs de la coloration syntaxique, alignées sur print.css. */
const TOKEN_COLORS: [RegExp, string][] = [
  [/\b(?:comment|prolog|doctype|cdata)\b/, "66707C"],
  [/\b(?:selector|attr-name|string|char|inserted|regex)\b/, "23702F"],
  [/\b(?:atrule|attr-value|keyword|important)\b/, "7A2FA0"],
  [/\b(?:function|class-name|builtin)\b/, "1A56A8"],
  [/\b(?:property|tag|boolean|number|constant|symbol|deleted)\b/, "A3400B"],
  [/\b(?:variable|parameter)\b/, "93312F"],
  [/\b(?:punctuation|operator|entity|url)\b/, "55606D"],
];

const CALLOUT_COLORS: [RegExp, string][] = [
  [/^(?:tip|hint|important)$/, "087076"],
  [/^(?:success|check|done)$/, "1E7337"],
  [/^(?:question|help|faq|warning|caution|attention)$/, "9E5408"],
  [/^(?:failure|fail|missing|danger|error|bug)$/, "B22228"],
  [/^example$/, "6842AA"],
  [/^(?:quote|cite)$/, "5A6370"],
];

const BLOCK_TAGS = /^(?:ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CENTER|DETAILS|DD|DIV|DL|DT|FIGURE|FOOTER|H[1-6]|HEADER|HR|MAIN|OL|P|PRE|SECTION|SUMMARY|TABLE|UL)$/;

function hex(color: string | null | undefined): string | undefined {
  const rgb = color ? parseColor(color) : null;
  return rgb ? rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase() : undefined;
}

/** Teinte claire d'une couleur, comme `color-mix` dans la feuille de style. */
function tint(color: string, amount: number): string {
  const rgb = parseColor(`#${color}`) ?? [0, 0, 0];
  return rgb.map(v => Math.round(255 - (255 - v) * amount).toString(16).padStart(2, "0")).join("").toUpperCase();
}

const line = (color: string, size = 4, space = 0): IBorderOptions => ({style: BorderStyle.SINGLE, size, color, space});
const NO_LINE: IBorderOptions = {style: BorderStyle.NONE, size: 0, color: "auto"};
const NO_BORDERS = {top: NO_LINE, bottom: NO_LINE, left: NO_LINE, right: NO_LINE};

class WordBuilder {
  private readonly look: Look;
  private readonly accent: string;
  private readonly accentInk: string;
  private readonly contentWidth: number;
  private readonly maxImageHeight: number;
  private readonly orderedStarts = new Set<number>([1]);
  private listInstances = 0;
  private pageBreakPending = false;
  private footnotes = new Map<string, Element>();

  constructor(private readonly parts: DocumentParts, private readonly warnings: Set<string>, private readonly media: Map<unknown, Promise<WordImage>>) {
    const {settings, geometry} = parts;
    this.look = LOOKS[settings.style];
    this.accent = hex(readableOnWhite(settings.accent, 3)) ?? "0F766E";
    this.accentInk = hex(readableOnWhite(settings.accent, 5)) ?? this.accent;
    this.contentWidth = Math.floor((geometry.width - geometry.margin.left - geometry.margin.right) * TWIP_PER_MM);
    this.maxImageHeight = Math.floor(geometry.contentHeight * 0.86);
  }

  async sections(): Promise<ISectionOptions[]> {
    const {parts} = this;
    const {notes, settings, single, toc} = parts;
    const body: Block[] = [];
    for (const [i, note] of notes.entries()) {
      if (!single) body.push(...this.chapterHead(note, i > 0 && settings.chapterPageBreak));
      const nested = parts.nestedToc.get(note);
      body.push(...(nested ? this.tocRows(nested) : await this.note(note)));
    }

    const tocBlocks = toc.length ? [this.tocTitle(), ...this.tocRows(toc)] : [];
    const running = single ? "none" : "chapter";
    if (parts.cover) {
      return [
        this.section(await this.cover(), "cover"),
        ...(tocBlocks.length ? [this.section(tocBlocks, "none")] : []),
        this.section(body, running),
      ];
    }
    const front = [...this.masthead(), ...tocBlocks];
    // Un sommaire court tient sur la première page avec le début du texte ; un long a sa propre section.
    if (single && toc.length <= 18) return [this.section([...front, ...body], running, true)];
    return tocBlocks.length
      ? [this.section(front, "none", true), this.section(body, running)]
      : [this.section([...front, ...body], running, true)];
  }

  get orderedConfigs(): number[] {
    return [...this.orderedStarts];
  }

  get styleLook(): {look: Look; accentInk: string} {
    return {look: this.look, accentInk: this.accentInk};
  }

  // ── Pages liminaires ─────────────────────────────────────────

  private async cover(): Promise<Block[]> {
    const {info, settings, geometry} = this.parts;
    const blocks: Block[] = [];
    const drop = Math.floor(geometry.height * TWIP_PER_MM * 0.27);
    if (info.logoUrl) {
      try {
        const logo = await loadWordImage(info.logoUrl);
        blocks.push(this.paragraph([this.picture(logo, info.title, 210, 100)], {spacing: {after: 0}}));
      } catch {
        this.warnings.add("Logo illisible : il n'apparaît pas dans le document Word.");
      }
    }
    const top = {before: blocks.length ? Math.floor(drop * 0.7) : drop};
    if (info.location) blocks.push(this.paragraph([this.text(info.location, {bold: true, color: this.accentInk, size: 20})], {spacing: {...top, after: 160}}));
    blocks.push(
      this.paragraph([new Bookmark({id: bookmarkName("title"), children: [this.text(info.title, {})]})],
        {style: "Title", spacing: info.location ? {after: 160} : {...top, after: 160}}),
    );
    if (info.subtitle) blocks.push(this.paragraph([this.text(info.subtitle, {color: SOFT, size: 27})], {spacing: {after: 200}}));
    blocks.push(
      this.paragraph([], {border: {top: line(this.accent, 24)}, indent: {right: Math.max(0, this.contentWidth - 1250)}, spacing: {before: 200, after: Math.floor(drop * 1.15)}}),
    );
    if (info.author) blocks.push(this.paragraph([this.text(info.author, {bold: true})], {spacing: {after: 20}}));
    blocks.push(this.paragraph([this.text(formatDate(info.date, settings.language), {color: SOFT})], {spacing: {after: 120}}));
    if (info.mention) blocks.push(this.paragraph([this.text(info.mention, {bold: true, color: this.accentInk})], {}));
    return blocks;
  }

  private masthead(): Block[] {
    const {info, settings, notes, single} = this.parts;
    const target = single && notes[0] ? notes[0].id : "title";
    const byline = [info.author, formatDate(info.date, settings.language), info.mention].filter(Boolean).join(" · ");
    return [
      this.paragraph([new Bookmark({id: bookmarkName(target), children: [this.text(info.title, {})]})], {style: "Title", spacing: {after: 80}}),
      ...(info.subtitle ? [this.paragraph([this.text(info.subtitle, {color: SOFT, size: this.look.size + 3})], {spacing: {after: 80}})] : []),
      this.paragraph([this.text(byline, {color: FAINT, size: 18})], {border: {bottom: line(this.accent, 8, 8)}, spacing: {after: 360}}),
    ];
  }

  private tocTitle(): Block {
    return this.paragraph([this.text(TOC_TITLES[this.parts.settings.language], {})], {style: "ObsidocTocTitle"});
  }

  private tocRows(rows: TocRow[]): Block[] {
    const single = this.parts.single;
    return rows.map((row, i) => {
      if (row.kind === "group") {
        return this.paragraph([this.text(row.label, {bold: true, color: this.accentInk})],
          {keepNext: true, spacing: {before: 280, after: 60}, border: {bottom: line(LINE, 4, 2)}});
      }
      const depth = Math.min(8, row.depth + (single ? 0 : 1));
      const children: ParagraphChild[] = [this.text(row.label, {})];
      if (row.folder) children.push(this.text(`  ${row.folder}`, {color: FAINT, bold: false, size: this.look.size - 4}));
      children.push(new TextRun({children: [new Tab()]}), new PageReference(bookmarkName(row.target), {hyperlink: true}));
      return this.paragraph([new InternalHyperlink({anchor: bookmarkName(row.target), children})], {
        style: `TOC${Math.max(1, depth)}`,
        keepNext: row.kind === "note" && rows[i + 1]?.kind === "heading",
        indent: {left: Math.max(0, depth - 1) * 300, right: 500},
        tabStops: [{type: TabStopType.RIGHT, position: this.contentWidth, leader: LeaderType.DOT}],
      });
    });
  }

  private chapterHead(note: RenderedNote, pageBreak: boolean): Block[] {
    const folder = note.source.group.split("/").filter(Boolean).join(" › ");
    return [
      ...(folder ? [this.paragraph([this.text(folder, {bold: true, color: this.accentInk, size: 19})], {keepNext: true, pageBreakBefore: pageBreak, spacing: {after: 40}})] : []),
      this.paragraph([new Bookmark({id: bookmarkName(note.id), children: [this.text(note.title, {})]})], {
        heading: HeadingLevel.HEADING_1,
        pageBreakBefore: pageBreak && !folder,
        border: {bottom: line(this.accent, 8, 6)},
        spacing: {before: pageBreak || folder ? 0 : 480, after: 320},
      }),
    ];
  }

  private section(blocks: Block[], kind: "cover" | "none" | "chapter", hideFirstHeader = false): ISectionOptions {
    const {info, settings, geometry: g} = this.parts;
    const twip = (mm: number) => Math.round(mm * TWIP_PER_MM);
    const shown = settings.headerFooter && kind !== "cover";
    const small = {size: 16, color: FAINT};
    const tabStops = [{type: TabStopType.RIGHT, position: this.contentWidth}];

    const header = new Header({children: [new Paragraph({
      tabStops,
      border: {bottom: line(LINE, 4, 4)},
      children: [
        new TextRun({text: info.title, ...small}),
        // « STYLEREF 1 » désigne le style Titre 1 dans toutes les langues de Word.
        ...(kind === "chapter" ? [new TextRun({children: [new Tab()], ...small}), new SimpleField("STYLEREF 1", {text: "", ...small})] : []),
      ],
    })]});
    const footer = new Footer({children: [new Paragraph({
      tabStops,
      children: [
        new TextRun({text: [info.author, info.mention].filter(Boolean).join(" · "), ...small}),
        new TextRun({children: [new Tab(), PageNumber.CURRENT], size: 16, bold: true, color: this.accentInk}),
        new TextRun({children: [" / ", PageNumber.TOTAL_PAGES], ...small}),
      ],
    })]});
    const blank = {headers: {default: new Header({children: [new Paragraph({})]})}, footers: {default: new Footer({children: [new Paragraph({})]})}};

    return {
      properties: {
        titlePage: shown && hideFirstHeader,
        page: {
          size: {
            // La bibliothèque échange elle-même largeur et hauteur en paysage.
            width: twip(Math.min(g.width, g.height)),
            height: twip(Math.max(g.width, g.height)),
            orientation: settings.landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
          },
          margin: {top: twip(g.margin.top), right: twip(g.margin.right), bottom: twip(g.margin.bottom), left: twip(g.margin.left), header: twip(g.margin.top * 0.48), footer: twip(g.margin.bottom * 0.46)},
          ...(kind === "cover" ? {borders: {pageBorders: {offsetFrom: "page" as const}, pageBorderLeft: line(this.accent, 96, 0)}} : {}),
        },
      },
      ...(shown
        ? {headers: {default: header, ...(hideFirstHeader ? {first: new Header({children: [new Paragraph({})]})} : {})}, footers: {default: footer, ...(hideFirstHeader ? {first: footer} : {})}}
        : blank),
      children: this.finish(blocks),
    };
  }

  // ── Blocs ────────────────────────────────────────────────────

  private async note(note: RenderedNote): Promise<Block[]> {
    this.footnotes = new Map(Array.from(note.body.querySelectorAll(".footnotes li[id]"), li => [li.id, li]));
    this.pageBreakPending = false;
    return this.children(note.body, {indent: 0, width: this.contentWidth, depth: -1});
  }

  private async children(parent: Element, context: Context, first?: Partial<ParagraphDraft>): Promise<Block[]> {
    const blocks: Block[] = [];
    let inline: Node[] = [];
    let lead = first;

    const flush = async () => {
      if (!inline.length) return;
      const runs = await this.runs(inline, {color: context.color});
      const visible = inline.some(node => node.textContent?.trim() || (node instanceof Element && (node.matches("img, svg, .od-check, [class^='od-block-']") || node.querySelector("img, svg, [class^='od-block-']"))));
      inline = [];
      if (!visible) return;
      blocks.push(this.paragraph(runs, {...lead}, context));
      lead = undefined;
    };

    for (const node of Array.from(parent.childNodes)) {
      const isBlock = node instanceof Element && (BLOCK_TAGS.test(node.tagName) || node.matches(".mermaid, .math-block, mjx-container[display=true]"));
      if (!isBlock) {
        if (node.nodeType !== Node.COMMENT_NODE) inline.push(node);
        continue;
      }
      await flush();
      const element = node as Element;
      if (lead && !element.matches("p")) {
        // Puce dont le contenu commence par un bloc (code, tableau) : elle garde sa propre ligne.
        blocks.push(this.paragraph([], {...lead, keepNext: true}, context));
        lead = undefined;
      }
      blocks.push(...await this.block(element, context, lead));
      lead = undefined;
    }
    await flush();
    if (lead) blocks.push(this.paragraph([], {...lead}, context));
    return blocks;
  }

  private async block(el: Element, context: Context, lead?: Partial<ParagraphDraft>): Promise<Block[]> {
    if (el.matches(".footnotes")) return [];
    if (el.matches(".od-pagebreak")) {
      this.pageBreakPending = true;
      return [];
    }
    if (el.matches(".callout")) return this.withPageBreak(() => this.callout(el, context));
    if (el.matches(".mermaid") || el.matches(".math-block, mjx-container")) return this.figureLike(el, context);
    if (el.matches(".od-embed")) {
      return this.children(el, {...context, indent: context.indent + 200, width: context.width - 200, bar: tint(this.accent, 0.4)});
    }

    switch (el.tagName) {
      case "P": {
        const runs = await this.runs(Array.from(el.childNodes), {color: context.color});
        return [this.paragraph(runs, {...lead, keepNext: el.classList.contains("od-lead")}, context)];
      }
      case "H1": case "H2": case "H3": case "H4": case "H5": case "H6":
        return [await this.heading(el, context)];
      case "UL": case "OL":
        return this.list(el, context);
      case "PRE":
        return this.code(el, context);
      case "TABLE":
        return this.withPageBreak(() => this.table(el as HTMLTableElement, context));
      case "FIGURE":
        return this.figure(el, context);
      case "HR":
        return [this.paragraph([], {border: {bottom: line(LINE, 4)}, spacing: {before: 120, after: 240}}, context)];
      case "BLOCKQUOTE":
        return this.children(el, {...context, indent: context.indent + 240, width: context.width - 240, bar: "C3CAD3", color: SOFT});
      case "SUMMARY": case "DT":
        return [this.paragraph(await this.runs(Array.from(el.childNodes), {bold: true}), {keepNext: true}, context)];
      case "DD":
        return this.children(el, {...context, indent: context.indent + LIST_STEP, width: context.width - LIST_STEP});
      default:
        return this.children(el, context, lead);
    }
  }

  private async heading(el: Element, context: Context): Promise<Block> {
    const relative = Number(/od-h(\d)/.exec(el.className)?.[1] ?? el.tagName[1]);
    // Titre 1 est réservé aux noms de notes, comme dans les signets du PDF.
    const level = Math.min(6, relative + (this.parts.single ? 0 : 1));
    const runs = await this.runs(Array.from(el.childNodes), {});
    const children = el.id ? [new Bookmark({id: bookmarkName(el.id), children: runs})] : runs;
    const embedded = context.bar !== undefined || context.depth >= 0;
    const headings = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
    // Les titres transclus sont mis en forme sans entrer dans le plan du document.
    return embedded
      ? this.paragraph(await this.runs(Array.from(el.childNodes), {bold: true, size: this.look.size + 2}), {keepNext: true, spacing: {before: 160, after: 80}}, context)
      : this.paragraph(children, {heading: headings[level - 1]}, context);
  }

  private async list(el: Element, context: Context): Promise<Block[]> {
    const depth = Math.min(8, context.depth + 1);
    const base = context.indent;
    const inner: Context = {...context, depth, indent: base + LIST_STEP, width: context.width - LIST_STEP};
    const start = Number(el.getAttribute("start") ?? 1) || 1;
    if (el.tagName === "OL") this.orderedStarts.add(start);
    const instance = ++this.listInstances;

    const blocks: Block[] = [];
    for (const li of Array.from(el.children).filter(child => child.tagName === "LI")) {
      const task = li.querySelector(":scope > .od-check, :scope > p:first-child > .od-check") !== null;
      const lead: Partial<ParagraphDraft> = {
        indent: {left: inner.indent, hanging: LIST_STEP},
        ...(task ? {tabStops: [{type: TabStopType.LEFT, position: inner.indent}]}
          : {numbering: el.tagName === "OL" ? {reference: `ordered-${start}`, level: depth, instance} : {reference: "bullets", level: depth}}),
      };
      const items = await this.children(li, inner, lead);
      if (li.querySelector(":scope > ul, :scope > ol, :scope > pre, :scope > table, :scope > figure") && items[0]?.kind === "paragraph") items[0].draft.keepNext = true;
      for (const item of items) if (item.kind === "paragraph") item.tight = true;
      blocks.push(...items);
    }
    const last = blocks[blocks.length - 1];
    if (context.depth < 0 && last?.kind === "paragraph") last.tight = false;
    return blocks;
  }

  private code(pre: Element, context: Context): Block[] {
    const text = (pre.textContent ?? "").replace(/\t/g, "    ").replace(/\s+$/, "");
    const inset = 120;
    const size = codeSize(text, this.look.code, (context.width - inset * 2) / 20);
    const runs: ParagraphChild[] = [];
    const lines = text.split("\n").length;
    let written = 0;

    const write = (value: string, color?: string) => {
      const clipped = value.slice(0, Math.max(0, text.length - written));
      written += value.length;
      clipped.split("\n").forEach((part, i) => {
        if (i > 0) runs.push(new TextRun({break: 1, font: CODE_FONT, size}));
        if (part) runs.push(...this.symbolRuns(part, {font: CODE_FONT, size, color: color ?? INK, noProof: true}));
      });
    };
    const walk = (node: Node, color?: string) => {
      if (node.nodeType === Node.TEXT_NODE) {
        write((node.textContent ?? "").replace(/\t/g, "    "), color);
        return;
      }
      if (!(node instanceof Element)) return;
      const own = node.classList.contains("token") ? TOKEN_COLORS.find(([pattern]) => pattern.test(node.className))?.[1] : undefined;
      for (const child of Array.from(node.childNodes)) walk(child, own ?? color);
    };
    walk(pre);

    const edge = line("DFE4EA", 4, 5);
    const box: Partial<ParagraphDraft> = {
      border: {top: edge, bottom: edge, left: edge, right: edge},
      shading: {type: ShadingType.CLEAR, fill: "F6F7F9", color: "auto"},
      indent: {left: context.indent + inset, right: inset},
    };
    const spacing = {line: 240, lineRule: LineRuleType.AUTO};
    const language = (pre as HTMLElement).dataset.lang;
    const blocks: Block[] = [];
    const boxed = (block: Block, box: "start" | "end" | "both"): Block => block.kind === "paragraph" ? {...block, box} : block;
    if (language) {
      blocks.push(boxed(this.paragraph([this.text(language, {bold: true, color: FAINT, size: 15})], {...box, keepNext: true, spacing: {...spacing, before: 100, after: 0}}), "start"));
    }
    // Un bloc court n'est jamais coupé ; un long l'est, sans laisser de ligne isolée.
    blocks.push(boxed(this.paragraph(runs, {...box, keepLines: lines <= 26, spacing: {...spacing, before: language ? 0 : 100, after: 200}}), language ? "end" : "both"));
    return blocks;
  }

  private async table(el: HTMLTableElement, context: Context): Promise<Block> {
    const rows = Array.from(el.rows).filter(row => row.cells.length);
    // Grille réelle, cellules fusionnées comprises.
    const columns: {word: number; line: number}[] = [];
    const taken: boolean[][] = rows.map(() => []);
    const places: number[][] = rows.map((row, r) => Array.from(row.cells, cell => {
      let column = 0;
      while (taken[r]?.[column]) column++;
      for (let i = 0; i < Math.min(cell.rowSpan || rows.length, rows.length - r); i++) {
        for (let j = 0; j < cell.colSpan; j++) (taken[r + i] ??= [])[column + j] = true;
      }
      if (cell.colSpan === 1) {
        const text = cell.innerText || cell.textContent || "";
        const measure = columns[column] ??= {word: 3, line: 3};
        const factor = cell.tagName === "TH" || cell.querySelector("code, strong") ? 1.12 : 1;
        for (const part of text.split("\n")) measure.line = Math.max(measure.line, part.trim().length * factor);
        for (const word of text.split(/[\s/\\-]+/)) measure.word = Math.max(measure.word, Math.min(28, word.length * factor));
        if (cell.querySelector("img, svg")) measure.line = Math.max(measure.line, 30);
      }
      return column;
    }));
    const count = Math.max(1, ...taken.map(row => row.length));
    for (let i = 0; i < count; i++) columns[i] ??= {word: 3, line: 3};

    const size = this.look.size - 2;
    const padding = 200;
    const {widths, shrink} = columnWidths(columns, context.width, size * 5.3, padding);
    const cellSize = Math.max(12, Math.floor(size * shrink));
    const short = rows.length <= 9;

    const cells: {children: Block[]; cell: HTMLTableCellElement; column: number}[][] = [];
    for (const [r, row] of rows.entries()) {
      const line: typeof cells[number] = [];
      for (const [c, cell] of Array.from(row.cells).entries()) {
        const column = places[r]?.[c] ?? c;
        const width = widths.slice(column, column + cell.colSpan).reduce((a, b) => a + b, 0) - padding;
        const alignment = /center/.test(cell.style.textAlign || cell.align) ? AlignmentType.CENTER : /right/.test(cell.style.textAlign || cell.align) ? AlignmentType.RIGHT : undefined;
        const blocks = await this.withRunDefaults({size: cellSize, bold: cell.tagName === "TH" || undefined}, () => this.children(cell, {indent: 0, width, depth: -1}));
        for (const block of blocks) {
          if (block.kind !== "paragraph") continue;
          block.draft.alignment ??= alignment;
          block.tight = true;
        }
        line.push({children: blocks, cell, column});
      }
      cells.push(line);
    }

    const accent = this.accent;
    const build = (indent: number) => new Table({
      layout: TableLayoutType.FIXED,
      width: {size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA},
      columnWidths: widths,
      indent: {size: indent, type: WidthType.DXA},
      borders: {...NO_BORDERS, insideHorizontal: NO_LINE, insideVertical: NO_LINE},
      rows: rows.map((row, r) => {
        const header = row.parentElement?.tagName === "THEAD";
        return new TableRow({
          tableHeader: header,
          cantSplit: (row.textContent?.length ?? 0) < 1800,
          keepNext: r < rows.length - 1 && (header || short),
          children: (cells[r] ?? []).map(({children, cell, column}) => new TableCell({
            columnSpan: cell.colSpan > 1 ? cell.colSpan : undefined,
            rowSpan: cell.rowSpan > 1 ? Math.min(cell.rowSpan, rows.length - r) : undefined,
            width: {size: widths.slice(column, column + cell.colSpan).reduce((a, b) => a + b, 0), type: WidthType.DXA},
            margins: {top: 70, bottom: 70, left: 100, right: 100},
            verticalAlign: header ? VerticalAlignTable.BOTTOM : VerticalAlignTable.TOP,
            shading: cell.tagName === "TH" && header ? {type: ShadingType.CLEAR, fill: tint(accent, 0.08), color: "auto"} : undefined,
            borders: {top: NO_LINE, left: NO_LINE, right: NO_LINE, bottom: header ? line(accent, 8) : line(LINE, 4)},
            children: this.finish(children, true),
          })),
        });
      }),
    });
    return {kind: "table", build, indent: context.indent};
  }

  private async callout(el: Element, context: Context): Promise<Block> {
    const type = el.getAttribute("data-callout") ?? "note";
    const color = CALLOUT_COLORS.find(([pattern]) => pattern.test(type))?.[1] ?? "3B5B92";
    const title = el.querySelector(":scope > .callout-title .callout-title-inner") ?? el.querySelector(":scope > .callout-title");
    const content = el.querySelector(":scope > .callout-content");
    const inner: Context = {indent: 0, width: context.width - 320, depth: -1};
    const blocks = content ? await this.children(content, inner) : [];
    const head = title ? [this.paragraph(await this.runs(Array.from(title.childNodes), {bold: true, color}), {keepNext: blocks.length > 0, spacing: {after: 60}})] : [];
    const width = context.width;
    const edge = line(tint(color, 0.35), 4);
    return {
      kind: "table",
      indent: context.indent,
      build: indent => new Table({
        layout: TableLayoutType.FIXED,
        width: {size: width, type: WidthType.DXA},
        columnWidths: [width],
        indent: {size: indent, type: WidthType.DXA},
        rows: [new TableRow({
          cantSplit: (el.textContent?.length ?? 0) < 1500,
          children: [new TableCell({
            width: {size: width, type: WidthType.DXA},
            margins: {top: 100, bottom: 100, left: 160, right: 160},
            shading: {type: ShadingType.CLEAR, fill: tint(color, 0.06), color: "auto"},
            borders: {top: edge, right: edge, bottom: edge, left: line(color, 24)},
            children: this.finish([...head, ...blocks], true),
          })],
        })],
      }),
    };
  }

  private async figure(el: Element, context: Context): Promise<Block[]> {
    const caption = el.querySelector("figcaption");
    const pictures = Array.from(el.childNodes).filter(node => node !== caption);
    const runs = await this.runs(pictures, {}, context.width);
    const blocks = [this.paragraph(runs, {alignment: AlignmentType.CENTER, keepNext: caption !== null, spacing: {before: 160, after: caption ? 80 : 220}}, {...context, bar: undefined})];
    if (caption) blocks.push(this.paragraph(await this.runs(Array.from(caption.childNodes), {color: FAINT, size: this.look.size - 3}), {alignment: AlignmentType.CENTER, spacing: {after: 220}}, {...context, bar: undefined}));
    return blocks;
  }

  private async figureLike(el: Element, context: Context): Promise<Block[]> {
    const runs = await this.runs([el], {}, context.width);
    return runs.length ? [this.paragraph(runs, {alignment: AlignmentType.CENTER, spacing: {before: 160, after: 220}}, {...context, bar: undefined})] : [];
  }

  // ── Texte ────────────────────────────────────────────────────

  private runDefaults: RunFormat = {};

  /** Applique un format à tout ce qui est produit pendant `work` (cellules de tableau). */
  private async withRunDefaults<T>(format: RunFormat, work: () => Promise<T>): Promise<T> {
    const previous = this.runDefaults;
    this.runDefaults = {...previous, ...format};
    try {
      return await work();
    } finally {
      this.runDefaults = previous;
    }
  }

  private text(value: string, format: RunFormat): TextRun {
    return new TextRun({text: clean(value), ...format});
  }

  private symbolRuns(value: string, format: RunFormat): TextRun[] {
    return splitSymbols(clean(value)).map(part => new TextRun({text: part.text, ...format, ...(part.symbol ? {font: SYMBOL_FONT} : {})}));
  }

  private async runs(nodes: Node[], format: RunFormat, width?: number): Promise<ParagraphChild[]> {
    const out: ParagraphChild[] = [];
    const available = width ?? this.contentWidth;
    // Le HTML fusionne les blancs, y compris d'un élément à l'autre.
    let spaced = true;
    // Un <br> en tête ou en fin de bloc n'a aucun effet à l'écran : on ne l'écrit que si du contenu l'entoure.
    let started = false;
    let breaks = 0;
    const content = (sink: ParagraphChild[]) => {
      if (started) for (; breaks > 0; breaks--) sink.push(new TextRun({break: 1}));
      breaks = 0;
      started = true;
    };

    const visit = async (node: Node, style: RunFormat, sink: ParagraphChild[]): Promise<void> => {
      if (node.nodeType === Node.TEXT_NODE) {
        let value = (node.textContent ?? "").replace(/[ \t\r\n\f]+/g, " ");
        if (spaced) value = value.replace(/^ /, "");
        if (!value) return;
        if (value.trim()) content(sink);
        spaced = value.endsWith(" ");
        sink.push(...this.symbolRuns(value, style));
        return;
      }
      if (!(node instanceof Element)) return;
      const into = async (next: RunFormat, target = sink) => {
        for (const child of Array.from(node.childNodes)) await visit(child, next, target);
      };

      if (node.tagName === "BR") {
        breaks++;
        spaced = true;
        return;
      }
      if (node instanceof HTMLImageElement) {
        content(sink);
        sink.push(await this.image(node, available));
        spaced = false;
        return;
      }
      if (node.tagName.toLowerCase() === "svg") {
        content(sink);
        sink.push(await this.svg(node as SVGSVGElement, available));
        spaced = false;
        return;
      }
      if (node.matches("mjx-container, .math")) {
        content(sink);
        sink.push(...this.math(node));
        spaced = false;
        return;
      }
      if (node.matches(".od-check")) {
        const done = node.matches(".is-done, .is-cancelled, .is-partial");
        content(sink);
        sink.push(this.text(done ? "☑" : "☐", {...style, color: done ? this.accentInk : "94A3B8"}), new TextRun({children: [new Tab()]}));
        spaced = true;
        return;
      }
      if (node.matches(".od-missing")) {
        const [kind, name] = Array.from(node.children, child => child.textContent ?? "");
        content(sink);
        sink.push(this.text(`[${kind ?? ""} : ${name ?? ""}]`, {...style, color: FAINT}));
        spaced = false;
        return;
      }
      if (node.matches(".od-pageref")) {
        const target = (node as HTMLElement).dataset.page;
        const grey = {...style, color: FAINT, size: this.look.size - 3};
        if (target) sink.push(this.text(" (p. ", grey), new PageReference(bookmarkName(target), {hyperlink: true}), this.text(")", grey));
        return;
      }
      if (node.matches("[class^='od-block-']") && node.id) {
        sink.push(new Bookmark({id: bookmarkName(node.id), children: []}));
        return;
      }
      if (node.matches("sup.footnote-ref, a.footnote-link")) {
        const id = (node.matches("a") ? node : node.querySelector("a"))?.getAttribute("href")?.slice(1) ?? "";
        const source = this.footnotes.get(id);
        if (source) sink.push(new FootnoteReferenceRun({children: await this.footnote(source)}));
        return;
      }
      if (node.tagName === "A") {
        const href = node.getAttribute("href") ?? "";
        const children: ParagraphChild[] = [];
        await into({...style, color: this.accentInk, underline: {}}, children);
        if (!children.length) return;
        if (href.startsWith("#")) sink.push(new InternalHyperlink({anchor: bookmarkName(href.slice(1)), children}));
        else sink.push(new ExternalHyperlink({link: href, children}));
        return;
      }
      await into(this.inlineFormat(node, style));
    };

    for (const node of nodes) await visit(node, {...this.runDefaults, ...definedOnly(format)}, out);
    return out;
  }

  private inlineFormat(el: Element, style: RunFormat): RunFormat {
    const next = {...style};
    switch (el.tagName) {
      case "STRONG": case "B": next.bold = true; break;
      case "EM": case "I": case "CITE": case "VAR": next.italics = true; break;
      case "DEL": case "S": case "STRIKE": next.strike = true; break;
      case "U": case "INS": next.underline = {}; break;
      case "SUP": next.superScript = true; break;
      case "SUB": next.subScript = true; break;
      case "MARK": next.shading = {type: ShadingType.CLEAR, fill: "FDEEA3", color: "auto"}; break;
      case "CODE": case "KBD": case "SAMP": case "TT":
        next.font = CODE_FONT;
        next.size = Math.max(12, Number(style.size ?? this.look.size) - 3);
        next.shading = {type: ShadingType.CLEAR, fill: "EEF1F4", color: "auto"};
        next.noProof = true;
        break;
    }
    if (el.classList.contains("od-tag")) next.color = this.accentInk;
    const inline = (el as HTMLElement).style;
    if (inline?.color) next.color = hex(inline.color) ?? next.color;
    if (inline?.backgroundColor) {
      const fill = hex(inline.backgroundColor);
      if (fill) next.shading = {type: ShadingType.CLEAR, fill, color: "auto"};
    }
    return next;
  }

  private async footnote(source: Element): Promise<Paragraph[]> {
    const paragraphs = Array.from(source.querySelectorAll(":scope > p"));
    const result: Paragraph[] = [];
    for (const p of paragraphs.length ? paragraphs : [source]) {
      result.push(new Paragraph({children: await this.runs(Array.from(p.childNodes), {size: this.look.size - 4})}));
    }
    return result;
  }

  private math(node: Element): ParagraphChild[] {
    const latex = node.querySelector("mjx-math[data-latex]")?.getAttribute("data-latex");
    const display = node.matches(".math-block, [display=true]") || node.querySelector("[display=true]") !== null;
    try {
      if (!latex) throw new Error("source LaTeX absente");
      const math = new MathInline({children: latexToMath(latex)});
      return [display ? new MathParagraph({children: [math]}) : math];
    } catch (error) {
      const fallback = latex ?? node.textContent ?? "";
      this.warnings.add(`Word : la formule « ${fallback.slice(0, 60)} » n'a pas pu être convertie et reste en texte (${error instanceof Error ? error.message : String(error)}).`);
      return [this.text(fallback, {font: CODE_FONT, size: this.look.code})];
    }
  }

  private cached(key: unknown, load: () => Promise<WordImage>): Promise<WordImage> {
    let pending = this.media.get(key);
    if (!pending) this.media.set(key, pending = load());
    return pending;
  }

  private async image(img: HTMLImageElement, available: number): Promise<ParagraphChild> {
    try {
      const image = await this.cached(img.src, () => loadWordImage(img.src));
      const width = Number(img.getAttribute("width")) || undefined;
      return this.picture(image, img.alt, width ?? (Number(img.getAttribute("height")) ? Infinity : image.width), Number(img.getAttribute("height")) || Infinity, available);
    } catch {
      this.warnings.add(`Image illisible, remplacée par un repère : ${img.alt}`);
      return this.text(`[Image illisible : ${img.alt}]`, {color: FAINT});
    }
  }

  private async svg(svg: SVGSVGElement, available: number): Promise<ParagraphChild> {
    try {
      const image = await this.cached(svg, () => rasterizeSvg(svg, `#${this.accentInk}`));
      return this.picture(image, "Diagramme", image.width, Infinity, available);
    } catch (error) {
      console.error("Obsidoc : diagramme", error);
      this.warnings.add("Un diagramme n'a pas pu être converti en image pour Word.");
      return this.text("[Diagramme non converti]", {color: FAINT});
    }
  }

  /** Dimensionne sans jamais déborder de la colonne ni de la page. */
  private picture(image: WordImage, alt: string, maxWidth: number, maxHeight: number, available = this.contentWidth): ImageRun {
    const width = Math.min(maxWidth, available / TWIP_PER_PX);
    const height = Math.min(maxHeight, this.maxImageHeight);
    const scale = Math.min(width / image.width, height / image.height);
    return new ImageRun({
      type: image.type,
      data: image.data,
      transformation: {width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale))},
      altText: {name: alt || "Image", title: alt || "Image", description: alt || "Image"},
    });
  }

  // ── Assemblage ───────────────────────────────────────────────

  /** Un tableau ne peut pas porter de saut de page : c'est un paragraphe minuscule, juste avant, qui s'en charge. */
  private async withPageBreak(make: () => Promise<Block>): Promise<Block[]> {
    const before: Block[] = this.takePageBreak()
      ? [{kind: "paragraph", draft: {pageBreakBefore: true, spacing: {before: 0, after: 0, line: 20, lineRule: LineRuleType.EXACT}, children: []}}]
      : [];
    return [...before, await make()];
  }

  private takePageBreak(): boolean {
    const pending = this.pageBreakPending;
    this.pageBreakPending = false;
    return pending;
  }

  private paragraph(children: ParagraphChild[], options: Partial<ParagraphDraft>, context?: Context): Block {
    const draft: ParagraphDraft = {...options, children};
    if (context) {
      draft.indent ??= context.indent ? {left: context.indent} : undefined;
      if (context.bar) draft.border ??= {left: line(context.bar, 18, 8)};
      if (this.takePageBreak()) draft.pageBreakBefore = true;
    }
    return {kind: "paragraph", draft};
  }

  private finish(blocks: Block[], inCell = false): (Paragraph | Table)[] {
    const out: (Paragraph | Table)[] = [];
    const spacer = (after = 0) => new Paragraph({spacing: {before: 0, after, line: 120, lineRule: LineRuleType.EXACT}, children: []});
    blocks.forEach((block, i) => {
      const next = blocks[i + 1];
      const last = i === blocks.length - 1;
      if (block.kind === "table") {
        out.push(block.build(block.indent));
        // Word fusionne deux tableaux qui se suivent, et exige un paragraphe à la fin d'une cellule.
        if (next?.kind === "table" || (last && inCell)) out.push(spacer());
        else if (next?.kind === "paragraph" && !next.draft.pageBreakBefore && !next.draft.heading) next.draft.spacing = {...next.draft.spacing, before: Math.max(180, Number(next.draft.spacing?.before ?? 0))};
        return;
      }
      const {draft, tight} = block;
      if (tight || (inCell && !draft.spacing?.after)) draft.spacing = {after: 50, ...draft.spacing};
      if (inCell && last) draft.spacing = {...draft.spacing, after: 0};
      out.push(new Paragraph(draft));
      // Deux cadres identiques qui se touchent n'en feraient qu'un.
      if (block.box && block.box !== "start" && next?.kind === "paragraph" && next.box) out.push(spacer());
    });
    if (!out.length) out.push(new Paragraph({}));
    return out;
  }
}

function clean(text: string): string {
  // Caractères de contrôle interdits en XML : un seul suffit à rendre le fichier illisible.
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "");
}

function definedOnly(format: RunFormat): RunFormat {
  return Object.fromEntries(Object.entries(format).filter(([, value]) => value !== undefined)) as RunFormat;
}

export interface WordResult {
  bytes: Uint8Array;
  /** Nombre de pages calculé, si la mise en page a pu être suivie jusqu'au bout. */
  pages: number | null;
}

interface WriteOptions {
  updateFields: boolean;
  tightToc: boolean;
}

export async function buildDocx(parts: DocumentParts, warnings: Set<string>): Promise<WordResult> {
  const rows = [...parts.toc, ...[...parts.nestedToc.values()].flat()].filter(row => row.kind !== "group");
  const targets = [...new Set(rows.map(row => bookmarkName(row.target)))];
  const media = new Map<unknown, Promise<WordImage>>();
  const draft = await write(parts, warnings, media, {updateFields: false, tightToc: false});

  // Les numéros de page sont calculés comme Word le ferait. Si le calcul s'arrête en route, on préfère demander à
  // Word de les remplir à l'ouverture plutôt que d'en écrire de faux.
  if (!targets.every(target => draft.estimate?.bookmarks.has(target))) {
    warnings.add("Word : certains numéros de page n'ont pas pu être calculés. Word proposera de mettre à jour les champs à l'ouverture ; acceptez, puis enregistrez.");
    return {bytes: (await write(parts, warnings, media, {updateFields: true, tightToc: false})).bytes, pages: null};
  }

  // Un sommaire qui déborde de quelques lignes laisserait une page presque vide : on le resserre si cela suffit à la supprimer.
  const start = bookmarkName(parts.notes[0]?.id ?? "");
  if (parts.toc.length > 25 && !parts.single) {
    const tight = await write(parts, warnings, media, {updateFields: false, tightToc: true});
    const page = (result: Written) => Number(result.estimate?.bookmarks.get(start));
    if (page(tight) < page(draft)) return {bytes: tight.bytes, pages: tight.estimate?.pageCount ?? null};
  }
  return {bytes: draft.bytes, pages: draft.estimate?.pageCount ?? null};
}

interface Written {
  bytes: Uint8Array;
  estimate: EstimatedPageNumbers | null;
}

async function write(parts: DocumentParts, warnings: Set<string>, media: Map<unknown, Promise<WordImage>>, {updateFields, tightToc}: WriteOptions): Promise<Written> {
  let estimate: EstimatedPageNumbers | null = null;
  const {info, settings} = parts;
  const builder = new WordBuilder(parts, warnings, media);
  const sections = await builder.sections();
  const {look, accentInk} = builder.styleLook;
  const heading = (size: number, before: number, after: number, color = INK) => ({
    run: {font: look.font, size, bold: true, color},
    paragraph: {keepNext: true, keepLines: true, spacing: {before, after, line: 250, lineRule: LineRuleType.AUTO}},
  });
  const scale = look.size / 22;
  const step = (size: number) => Math.round(size * scale);
  // Une note seule n'a pas de titre de chapitre : ses propres titres commencent au style Titre 1.
  const chapter = heading(step(40), 0, 320);
  const levels = [heading(step(34), 440, 140), heading(step(28), 360, 120, accentInk), heading(step(24), 300, 100), heading(step(22), 260, 80, SOFT), heading(step(21), 240, 80, SOFT)];
  const [h1, h2, h3, h4, h5, h6] = parts.single ? [...levels, levels[4]] : [chapter, ...levels];
  const bullets = ["•", "◦", "▪"];
  const levelsOf = <T>(make: (level: number) => T): T[] => Array.from({length: 9}, (_, level) => make(level));
  const indentOf = (level: number) => ({paragraph: {indent: {left: LIST_STEP * (level + 1), hanging: LIST_STEP}}});

  const document = new Document({
    title: info.title,
    subject: info.subtitle || undefined,
    creator: info.author || "Obsidoc",
    lastModifiedBy: DOCX_AUTHOR_TAG,
    features: {updateFields},
    pageNumbers: updateFields ? undefined : (body, context) => {
      estimate = estimatePageNumbers(body, context);
      return estimate;
    },
    styles: {
      default: {
        document: {
          run: {font: look.font, size: look.size, color: INK, language: {value: settings.language === "fr" ? "fr-FR" : "en-GB"}},
          paragraph: {spacing: {after: look.after, line: look.line, lineRule: LineRuleType.AUTO}},
        },
        title: {run: {font: look.font, size: info.title.length > 60 ? 44 : parts.cover ? 64 : 46, bold: true, color: INK}, paragraph: {spacing: {line: 240, lineRule: LineRuleType.AUTO}}},
        heading1: h1, heading2: h2, heading3: h3, heading4: h4, heading5: h5, heading6: h6,
      },
      paragraphStyles: [
        {id: "ObsidocTocTitle", name: "Titre du sommaire", basedOn: "Normal", next: "Normal", run: {size: step(40), bold: true, color: INK}, paragraph: {keepNext: true, spacing: {after: 280}}},
        ...levelsOf(level => ({
          id: `TOC${level + 1}`,
          name: `toc ${level + 1}`,
          basedOn: "Normal",
          next: "Normal",
          run: level === 0 ? {bold: !parts.single, color: INK} : {color: SOFT, size: look.size - 1},
          paragraph: {spacing: {before: level === 0 && !parts.single ? (tightToc ? 80 : 110) : 0, after: tightToc ? 4 : 20, line: tightToc ? 236 : 250, lineRule: LineRuleType.AUTO}},
        })),
      ],
    },
    numbering: {
      config: [
        {reference: "bullets", levels: levelsOf(level => ({level, format: LevelFormat.BULLET, text: bullets[level % 3] ?? "•", alignment: AlignmentType.LEFT, style: {...indentOf(level), run: {font: look.font, color: accentInk}}}))},
        ...builder.orderedConfigs.map(start => ({
          reference: `ordered-${start}`,
          levels: levelsOf(level => ({level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, start, alignment: AlignmentType.LEFT, style: {...indentOf(level), run: {color: accentInk}}})),
        })),
      ],
    },
    sections,
  });
  const bytes = new Uint8Array(await (await Packer.toBlob(document)).arrayBuffer());
  return {bytes, estimate};
}
