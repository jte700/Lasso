// Figtree, The Loop's and the website's typeface, carried inside each
// recipient page: a hosted link is one self-contained page, and the page's
// policy loads nothing from elsewhere. A Latin subset of the variable font
// (fonts/figtree-latin.woff, from desktop/Fonts; licence in fonts/Figtree-OFL.txt).
import { readFileSync } from 'node:fs';

const FONT_URL = new URL('./fonts/figtree-latin.woff', import.meta.url);

function fontFace() {
  try {
    const data = readFileSync(FONT_URL).toString('base64');
    return `@font-face{font-family:"Figtree";font-style:normal;font-weight:300 900;font-display:swap;src:url(data:font/woff;base64,${data}) format("woff")}`;
  } catch (error) {
    // The system font stands in; the page still reads.
    process.emitWarning(`Figtree could not be read for share pages: ${error.message}`);
    return '';
  }
}

export const RECIPIENT_FONT_FACE = fontFace();
