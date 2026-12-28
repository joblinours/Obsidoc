import {writeFile} from "fs/promises";
import {join} from "path";
import interRegular from "../../assets/fonts/Inter-Regular.woff2";
import interItalic from "../../assets/fonts/Inter-Italic.woff2";
import interSemiBold from "../../assets/fonts/Inter-SemiBold.woff2";
import interBold from "../../assets/fonts/Inter-Bold.woff2";
import monoRegular from "../../assets/fonts/JetBrainsMonoNL-Regular.woff2";
import monoBold from "../../assets/fonts/JetBrainsMonoNL-Bold.woff2";
import serif400 from "../../assets/fonts/source-serif-4-latin-400-normal.woff2";
import serif400i from "../../assets/fonts/source-serif-4-latin-400-italic.woff2";
import serif600 from "../../assets/fonts/source-serif-4-latin-600-normal.woff2";
import serif700 from "../../assets/fonts/source-serif-4-latin-700-normal.woff2";
import serifExt400 from "../../assets/fonts/source-serif-4-latin-ext-400-normal.woff2";
import serifExt400i from "../../assets/fonts/source-serif-4-latin-ext-400-italic.woff2";
import serifExt600 from "../../assets/fonts/source-serif-4-latin-ext-600-normal.woff2";
import serifExt700 from "../../assets/fonts/source-serif-4-latin-ext-700-normal.woff2";

export {interRegular, interSemiBold};

interface Face {
  family: string;
  weight: number;
  style?: "italic";
  range?: string;
  data: string;
}

// Plages d'origine des fichiers Source Serif 4 distribués par Fontsource.
const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT = "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

const FACES: Face[] = [
  {family: "OD Sans", weight: 400, data: interRegular},
  {family: "OD Sans", weight: 400, style: "italic", data: interItalic},
  {family: "OD Sans", weight: 600, data: interSemiBold},
  {family: "OD Sans", weight: 700, data: interBold},
  {family: "OD Mono", weight: 400, data: monoRegular},
  {family: "OD Mono", weight: 700, data: monoBold},
  {family: "OD Serif", weight: 400, range: LATIN, data: serif400},
  {family: "OD Serif", weight: 400, style: "italic", range: LATIN, data: serif400i},
  {family: "OD Serif", weight: 600, range: LATIN, data: serif600},
  {family: "OD Serif", weight: 700, range: LATIN, data: serif700},
  {family: "OD Serif", weight: 400, range: LATIN_EXT, data: serifExt400},
  {family: "OD Serif", weight: 400, style: "italic", range: LATIN_EXT, data: serifExt400i},
  {family: "OD Serif", weight: 600, range: LATIN_EXT, data: serifExt600},
  {family: "OD Serif", weight: 700, range: LATIN_EXT, data: serifExt700},
];

/** Copie les polices dans le dossier de travail et renvoie les règles @font-face correspondantes. */
export async function installFonts(workDir: string): Promise<string> {
  const rules = await Promise.all(FACES.map(async (face, i) => {
    const name = `font-${i}.woff2`;
    await writeFile(join(workDir, name), Buffer.from(face.data, "base64"));
    return `@font-face{font-family:"${face.family}";font-weight:${face.weight};font-style:${face.style ?? "normal"};`
      + `src:url("${name}") format("woff2");${face.range ? `unicode-range:${face.range};` : ""}}`;
  }));
  return rules.join("\n");
}

/** Copie la feuille de style de MathJax (et ses polices) telle qu'Obsidian l'a construite pour les formules rendues. */
export async function installMathStyles(workDir: string): Promise<string> {
  const sheet = (document.getElementById("MJX-CHTML-styles") as HTMLStyleElement | null)?.sheet;
  if (!sheet) return "";
  let css = Array.from(sheet.cssRules).map(rule => rule.cssText).join("\n");
  const urls = new Set(Array.from(css.matchAll(/url\(["']?([^"')]+)["']?\)/g), m => m[1] ?? "").filter(u => u && !u.startsWith("data:")));
  let i = 0;
  for (const url of urls) {
    const name = `math-${i++}.woff2`;
    try {
      const response = await fetch(new URL(url, document.baseURI).href);
      if (!response.ok) throw new Error(String(response.status));
      await writeFile(join(workDir, name), Buffer.from(await response.arrayBuffer()));
      css = css.split(url).join(name);
    } catch (error) {
      console.warn("Obsidoc : police mathématique introuvable", url, error);
    }
  }
  return css;
}
