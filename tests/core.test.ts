import assert from "node:assert/strict";
import {test} from "node:test";
import {contrastOnWhite, parseColor, readableOnWhite} from "../src/core/color.ts";
import {findHeading, headingKeys, plainHeading, sameTitle, type NoteHeading} from "../src/core/headings.ts";
import {isBlank, MERMAID_INIT, prepareMarkdown} from "../src/core/markdown.ts";
import {bookmarkName, codeSize, columnWidths, splitSymbols} from "../src/core/word-layout.ts";
import {cleanNoteLabel, isTocNote, parseToc, parseTocLine} from "../src/core/toc-maker.ts";

const heading = (id: string, raw: string): NoteHeading => {
  const text = plainHeading(raw);
  return {id, level: 2, text, keys: headingKeys(raw, text)};
};

test("lignes ToC-Maker : note, titre et caractères piégeux", () => {
  assert.deepEqual(parseTocLine("- [[CBBH/1) Web Requests|CBBH -> 1) Web Requests]]"),
    {path: "CBBH/1) Web Requests", heading: null, label: "CBBH -> 1) Web Requests"});
  assert.deepEqual(parseTocLine("\t\t- [[N#les types d'attaque XSS :|les types d'attaque XSS :]]"),
    {path: "N", heading: "les types d'attaque XSS :", label: "les types d'attaque XSS :"});
  assert.deepEqual(parseTocLine("\t- [[N#a | b | c|a | b | c]]"), {path: "N", heading: "a | b | c", label: "a | b | c"});
  assert.deepEqual(parseTocLine("\t- [[N#C# et [[lien]]|C# et [[lien]]]]"), {path: "N", heading: "C# et [[lien]]", label: "C# et [[lien]]"});
  assert.deepEqual(parseTocLine("- [[Dossier/Note]]"), {path: "Dossier/Note", heading: null, label: "Note"});
  assert.equal(parseTocLine("- du texte avec [[un lien]]"), null);
});

test("une note est reconnue comme table ToC-Maker par son nom ou sa structure", () => {
  const generated = "# 0) Table of content\n\n- [[A/x|A -> x]]\n\t- [[A/x#t|t]]";
  assert.ok(isTocNote("0) Table of content", generated, "0) Table of content"));
  assert.ok(isTocNote("Ancien nom", generated, "Autre titre"));
  assert.equal(parseToc(generated).length, 2);
  assert.ok(!isTocNote("Index", "# Index\n\n- [[A]]\n- [[B]]", "Table of content"));
  assert.ok(!isTocNote("Index", "# Index\n\n- [[A]] — description\n- [[B#t|t]]", "Table of content"));
  assert.ok(!isTocNote("Table of content", "# Table of content\n\nDu texte.", "Table of content"));
  assert.equal(cleanNoteLabel("A -> x", "x"), "x");
  assert.equal(cleanNoteLabel("Libellé modifié", "x"), "Libellé modifié");
});

test("les titres se retrouvent malgré la mise en forme, et dans l'ordre s'ils se répètent", () => {
  const headings = [heading("a", "**Prévention**"), heading("b", "Voir [[N|la note]] `x_y`"), heading("c", "Prévention")];
  assert.equal(findHeading(headings, "Prévention"), 0);
  assert.equal(findHeading(headings, "Prévention", 1), 2);
  assert.equal(findHeading(headings, "**Prévention**", 1), 2);
  assert.equal(findHeading(headings, "Voir [[N|la note]] `x_y`"), 1);
  assert.equal(findHeading(headings, "absent"), -1);
});

test("titre de note répété en tête", () => {
  assert.ok(sameTitle("Web Requests", "1) Web Requests"));
  assert.ok(sameTitle("1.2 - Intro", "Intro"));
  assert.ok(!sameTitle("1)", "2)"));
  assert.ok(!sameTitle("Intro", "Conclusion"));
});

test("préparation du Markdown", () => {
  assert.equal(prepareMarkdown("---\na: 1\n---\nTexte", new Set()), "Texte");
  assert.match(prepareMarkdown("a\n%% saut de page %%\nb", new Set()), /od-pagebreak/);
  assert.match(prepareMarkdown("a\n<!-- pagebreak -->\nb", new Set()), /od-pagebreak/);
  assert.match(prepareMarkdown("phrase ^abc1", new Set(["abc1"])), /class="od-block-abc1"/);
  assert.equal(prepareMarkdown("2 ^abc1", new Set()), "2 ^abc1");

  const fenced = "```\n\\newpage\nx ^abc1\n```";
  assert.equal(prepareMarkdown(fenced, new Set(["abc1"])), fenced);
  const inline = "```code```\n\\newpage";
  assert.match(prepareMarkdown(inline, new Set()), /od-pagebreak/);
  const nested = "````\n```\n\\newpage\n```\n````";
  assert.equal(prepareMarkdown(nested, new Set()), nested);

  assert.equal(prepareMarkdown("```mermaid\ngraph TD\n```", new Set(), true).split("\n")[1], MERMAID_INIT);
  const configured = "```mermaid\n%%{init: {}}%%\ngraph TD\n```";
  assert.equal(prepareMarkdown(configured, new Set(), true), configured);
});

test("notes vides", () => {
  assert.ok(isBlank("---\ntags: [a]\n---\n\n%% brouillon %%\n"));
  assert.ok(isBlank("---\n---"));
  assert.ok(!isBlank("/"));
});

test("couleurs lisibles sur papier", () => {
  assert.deepEqual(parseColor("#0f8"), [0, 255, 136]);
  for (const color of ["#ffffff", "#ffe900", "rgb(0, 209, 167)"]) {
    const fixed = parseColor(readableOnWhite(color, 4.5) ?? "");
    assert.ok(fixed && contrastOnWhite(fixed) >= 4.5, color);
  }
  assert.equal(readableOnWhite("#112233", 4.5), "rgb(17, 34, 51)");
});

test("Word : signets, colonnes, code et symboles", () => {
  assert.match(bookmarkName("n12-h3"), /^od_n12_h3$/);
  assert.ok(bookmarkName("n1-b-" + "x".repeat(80)).length <= 40);

  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const wide = columnWidths([{word: 10, line: 200}, {word: 4, line: 6}], 9000, 100, 200);
  assert.ok(sum(wide.widths) <= 9000 && sum(wide.widths) > 8990);
  assert.ok((wide.widths[0] ?? 0) > (wide.widths[1] ?? 0) && (wide.widths[1] ?? 0) >= 600);
  assert.equal(wide.shrink, 1);
  const crowded = columnWidths(Array.from({length: 10}, () => ({word: 15, line: 60})), 9000, 100, 200);
  assert.ok(sum(crowded.widths) <= 9000 && crowded.shrink < 1 && crowded.shrink >= 0.72);

  const mixed = columnWidths([{word: 3, line: 3}, ...Array.from({length: 5}, () => ({word: 20, line: 60}))], 9000, 100, 200);
  assert.ok(sum(mixed.widths) <= 9000 && (mixed.widths[0] ?? 0) >= 200 + 300 * mixed.shrink - 1, "une colonne étroite garde ses mots entiers");

  assert.equal(codeSize("ls", 18, 450), 18);
  assert.ok(codeSize("x".repeat(95), 18, 450) < 18);
  assert.equal(codeSize("x".repeat(300), 18, 450), 18);
  assert.ok(codeSize("─".repeat(150), 18, 450) < 12);

  assert.deepEqual(splitSymbols("a → b ⇒ c"), [{text: "a → b ", symbol: false}, {text: "⇒", symbol: true}, {text: " c", symbol: false}]);
});
