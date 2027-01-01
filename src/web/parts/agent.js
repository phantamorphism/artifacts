// How an agent is drawn wherever it is somebody: in the bar, the history, the chat and under a document.
//
// The icon isn't chosen yet. Until it is, this is the plain shape that Palette gives an agent: round, with one sharp corner.
// To change it everywhere, change this one line. It is the path of a filled drawing on 24 by 24.
export const AGENT = "M12 0a12 12 0 0 1 0 24H.6A.6.6 0 0 1 0 23.4V12A12 12 0 0 1 12 0z";

const SVG = "http://www.w3.org/2000/svg";
/** The drawing. working: it does something right now. */
export function agent({ working = false } = {}) {
  const svg = document.createElementNS(SVG, "svg"), path = document.createElementNS(SVG, "path");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", "aria-hidden": "true", class: `agent${working ? " working" : ""}` })) svg.setAttribute(k, v);
  path.setAttribute("d", AGENT);
  svg.append(path);
  return svg;
}
