import "server-only";
import { headers } from "next/headers";
import QRCode from "qrcode";

/** Absolute address of this app as the browser reached it (so a label printed
 *  from the live site points at the live site). */
export async function appOrigin() {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

/** QR code as inline SVG markup (no external service). */
export function qrSvg(text: string) {
  return QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 1 });
}
