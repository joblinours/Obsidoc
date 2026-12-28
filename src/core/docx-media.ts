import {readFile} from "fs/promises";
import {fileURLToPath} from "url";
import {interRegular, interSemiBold} from "./fonts";

export interface WordImage {
  type: "png" | "jpg" | "gif";
  data: Uint8Array;
  /** Dimensions naturelles, en pixels CSS. */
  width: number;
  height: number;
}

const RASTER_SCALE = 3;

function sniff(bytes: Uint8Array): WordImage["type"] | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "gif";
  return null;
}

async function decode(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function toPng(img: CanvasImageSource, width: number, height: number, scale: number, background?: string): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas indisponible");
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Conversion en PNG impossible");
  return new Uint8Array(await blob.arrayBuffer());
}

/** Lit une image et la convertit en PNG si Word ne connaît pas son format (WebP, AVIF, SVG, BMP). */
export async function loadWordImage(src: string): Promise<WordImage> {
  const bytes = src.startsWith("file:")
    ? new Uint8Array(await readFile(fileURLToPath(src)))
    : new Uint8Array(await (await fetch(src)).arrayBuffer());
  const type = sniff(bytes);
  const isSvg = !type && /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 2048)));
  const img = await decode(new Blob([bytes.slice()], {type: isSvg ? "image/svg+xml" : type ? `image/${type === "jpg" ? "jpeg" : type}` : ""}));
  const width = img.naturalWidth || 600;
  const height = img.naturalHeight || 400;
  if (type) return {type, data: bytes, width, height};
  return {type: "png", data: await toPng(img, width, height, isSvg ? RASTER_SCALE : 1), width, height};
}

/** Dessine un SVG du document (diagramme Mermaid, Excalidraw…) dans un PNG net à l'impression. */
export async function rasterizeSvg(svg: SVGSVGElement, accent: string): Promise<WordImage> {
  const box = svg.viewBox.baseVal;
  const width = box?.width || Number.parseFloat(svg.getAttribute("width") ?? "") || 600;
  const height = box?.height || Number.parseFloat(svg.getAttribute("height") ?? "") || 400;

  const copy = svg.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("width", String(width));
  copy.setAttribute("height", String(height));
  copy.style.maxWidth = "none";
  copy.style.height = "";
  const variables = {
    "--pele-font": "\"OD Sans\", sans-serif", "--pele-fg": "#1c2430", "--pele-line": "#64748b", "--pele-border": "#94a3b8",
    "--pele-surface": "#f3f5f8", "--pele-accent": accent,
  };
  for (const [name, value] of Object.entries(variables)) copy.style.setProperty(name, value);
  // Une image SVG n'a accès à aucune ressource extérieure : la police voyage avec elle.
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = [[400, interRegular], [600, interSemiBold]]
    .map(([weight, data]) => `@font-face{font-family:"OD Sans";font-weight:${weight};src:url(data:font/woff2;base64,${data}) format("woff2")}`).join("");
  copy.prepend(style);

  const xml = new XMLSerializer().serializeToString(copy);
  const img = await decode(new Blob([xml], {type: "image/svg+xml"}));
  return {type: "png", data: await toPng(img, width, height, RASTER_SCALE, "#fff"), width, height};
}
