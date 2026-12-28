import type {ObsidocSettings, PageSize} from "../settings";

const MM = 96 / 25.4;

const SIZES: Record<PageSize, [number, number]> = {
  A4: [210, 297],
  A5: [148, 210],
  Letter: [215.9, 279.4],
  Legal: [215.9, 355.6],
};

/** Dimensions de la page, en millimètres sauf mention contraire. */
export interface Geometry {
  width: number;
  height: number;
  margin: {top: number; right: number; bottom: number; left: number};
  /** Zone de texte, en pixels CSS. */
  contentWidth: number;
  contentHeight: number;
}

export function geometry(settings: ObsidocSettings): Geometry {
  const [short, long] = SIZES[settings.pageSize];
  const [width, height] = settings.landscape ? [long, short] : [short, long];
  const tight = settings.pageSize === "A5" || settings.style === "compact";
  const margin = tight
    ? {top: 19, right: 15, bottom: 18, left: 15}
    : {top: 25, right: 21, bottom: 24, left: 21};
  return {
    width,
    height,
    margin,
    contentWidth: Math.floor((width - margin.left - margin.right) * MM),
    contentHeight: Math.floor((height - margin.top - margin.bottom) * MM),
  };
}
