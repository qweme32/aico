import { SVG, cleanupSVG, parseColors, isEmptyColor, runSVGO } from "@iconify/tools";
import { Resvg } from "@resvg/resvg-js";

/**
 * Pull the first <svg>...</svg> block out of arbitrary model text.
 * Handles markdown code fences and surrounding prose.
 */
export function extractSvg(text: string): string | null {
  if (!text) return null;
  // Drop code-fence markers so the regex sees raw markup.
  const unfenced = text.replace(/```[a-zA-Z]*\n?/g, "").replace(/```/g, "");
  const match = unfenced.match(/<svg[\s\S]*?<\/svg>/i);
  return match ? match[0].trim() : null;
}

/**
 * Validate + clean an SVG string via @iconify/tools and strip anything unsafe.
 * Throws if the SVG is invalid. Returns normalized markup safe to inject into the DOM.
 */
export function sanitizeSvg(input: string, monotone = false): string {
  // Hard strip obvious script vectors before the parser touches it.
  let raw = input
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son\w+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son\w+\s*=\s*'[^']*'/gi, "")
    // Remove external references (keep in-document #fragments).
    .replace(/(xlink:href|href)\s*=\s*"(?!#)[^"]*"/gi, "")
    .replace(/(xlink:href|href)\s*=\s*'(?!#)[^']*'/gi, "");

  const svg = new SVG(raw);
  cleanupSVG(svg); // validates structure, throws on garbage
  if (monotone) {
    parseColors(svg, {
      defaultColor: "currentColor",
      callback: (_attr, colorStr, color) =>
        !color || isEmptyColor(color) ? colorStr : "currentColor",
    });
  }
  runSVGO(svg);
  return svg.toString();
}

/**
 * Replace `currentColor` with a concrete color. Reference icons from Iconify use
 * `currentColor`, which the model reads as a literal string and gets confused by;
 * feeding a real color (e.g. white) makes monochrome references unambiguous.
 */
export function concretizeColor(svg: string, color = "#ffffff"): string {
  return svg.replace(/currentColor/gi, color);
}

/**
 * Render an SVG to a base64 PNG data URL, used as image input for the model.
 * Failures are non-fatal (caller can skip the image part).
 */
export function svgToPngDataUrl(svg: string, width = 128): string {
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: width } });
  const png = resvg.render().asPng();
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}
