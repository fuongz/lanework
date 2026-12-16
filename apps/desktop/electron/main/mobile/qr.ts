// The QR code of a pairing link (BE-40). The only file that imports the QR
// encoder (`uqr`, pure JS, no dependencies), so swapping it touches one file.
//
// NOTE: The result is an SVG data URL, so Settings can put it in an `<img>`
// under the `img-src 'self' data:` policy. The link, secret included, is in
// the picture and nowhere else: this file keeps and logs nothing.
import { renderSVG } from "uqr";

/** `text` as a QR code: `data:image/svg+xml;base64,...`. */
export function qrDataUrl(text: string): string {
  const svg = renderSVG(text, { ecc: "M", border: 2 });
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}
