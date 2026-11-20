import { QrCode } from './vendor/qrcodegen.js';

/** Encoding stays local; the launch link is never sent to a QR image service. */
export function authQrSvg(launchUrl) {
  const qr = QrCode.encodeText(launchUrl, QrCode.Ecc.MEDIUM);
  const quiet = 4, size = qr.size + quiet * 2, path = [];
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) {
    if (qr.getModule(x, y)) path.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="真人认证二维码" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${path.join('')}" fill="#000"/></svg>`;
}
