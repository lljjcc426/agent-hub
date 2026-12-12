import { renderSVG } from 'uqr';

export function connectorQr(url: string) {
  return 'data:image/svg+xml,' + encodeURIComponent(renderSVG(url, { pixelSize: 4, border: 4 }));
}
