import {stripFrontmatter} from "./toc-maker.ts";

const PAGE_BREAK = /^\s*(?:%%\s*(?:page-?break|saut de page)\s*%%|<!--\s*(?:page-?break|saut de page)\s*-->|\\(?:pagebreak|newpage))\s*$/i;
const BLOCK_ID = /^(.*\S)\s+\^([A-Za-z0-9-]+)\s*$/;

/**
 * Prépare le Markdown avant son rendu par Obsidian : retire les propriétés, traduit les marqueurs de saut
 * de page et matérialise les identifiants de bloc (`^id`), qu'Obsidian efface au rendu, pour que les liens
 * `[[note#^id]]` aient une cible dans le PDF. Le contenu des blocs de code n'est jamais modifié.
 *
 * `lightMermaid` impose un thème clair aux diagrammes : sans cela, ils garderaient les couleurs du thème sombre.
 */
export function prepareMarkdown(source: string, blockIds: ReadonlySet<string>, lightMermaid = false): string {
  let fence: {char: string; size: number} | null = null;
  let mermaidIndent: string | null = null;

  return stripFrontmatter(source).split(/\r?\n/).map(line => {
    const marker = /^[\s>]*(?:[-*+]\s+|\d+[.)]\s+)?(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker?.[1]) {
      const char = marker[1].charAt(0);
      const size = marker[1].length;
      const info = marker[2] ?? "";
      if (!fence) {
        // Une ligne « ```code``` » est du code en ligne, pas l'ouverture d'un bloc.
        if (!(char === "`" && info.includes("`"))) {
          fence = {char, size};
          if (lightMermaid && /^\s*mermaid\b/i.test(info)) mermaidIndent = line.slice(0, line.indexOf(char)).replace(/[^\s>]/g, " ");
        }
      } else if (char === fence.char && size >= fence.size && !info.trim()) {
        fence = null;
      }
      return line;
    }
    if (fence) {
      if (mermaidIndent === null) return line;
      const indent = mermaidIndent;
      mermaidIndent = null;
      // Un diagramme qui règle déjà sa configuration garde la sienne.
      return /^[\s>]*(?:---|%%\{)/.test(line) ? line : `${indent}%%{init: {"theme": "neutral"}}%%\n${line}`;
    }

    if (PAGE_BREAK.test(line)) return "\n<div class=\"od-pagebreak\"></div>\n";

    const block = BLOCK_ID.exec(line);
    if (block?.[1] && block[2] && blockIds.has(block[2].toLowerCase())) {
      return `${block[1]} <span class="od-block-${block[2].toLowerCase()}"></span>`;
    }
    return line;
  }).join("\n");
}

/** Vrai si la note ne contient rien à imprimer (propriétés et commentaires mis à part). */
export function isBlank(source: string): boolean {
  return stripFrontmatter(source).replace(/%%[\s\S]*?%%/g, "").replace(/<!--[\s\S]*?-->/g, "").trim() === "";
}
