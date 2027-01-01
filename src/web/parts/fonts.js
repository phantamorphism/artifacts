// Geist, the letters that Palette brings. They come with the script, as bytes, and not by an address: a document's frame has an
// origin of its own, so in Cell it could not fetch them, and neither page's policy has to allow any font for it.
// SIL Open Font License 1.1, Copyright Vercel, in collaboration with basement.studio. See licenses/geist.txt.
import geist from "palette-fonts/Geist.woff2";
import mono from "palette-fonts/GeistMono.woff2";
import serif from "palette-fonts/GeistSerif.woff2";

/** name, weight and bytes, for this page and for the frame of a document. */
export const FONTS = [["Geist", "100 900", geist], ["Geist Serif", "400", serif], ["Geist Mono", "100 900", mono]];
/** Until they are there, which is a moment, the system's own stand in. */
export function useFonts() {
  if (typeof FontFace !== "function") return;
  for (const [name, weight, bytes] of FONTS) { const face = new FontFace(name, bytes, { weight }); document.fonts.add(face); face.load().catch(() => {}); }
}
