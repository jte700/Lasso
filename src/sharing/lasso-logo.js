// Lasso's logo on recipient pages: the app icon itself, the mascot in white
// on flat ink, leaning in from the lower right with his head turned part way.
// The paths are desktop/MascotShape.swift placed as scripts/render-app-icon.swift
// places them, exported once into a 1024 square (y down); redraw them from
// there if the icon changes.

const INK = '#0a0b0d';
const SHADE = '#dfe5eb';
const EYES = '#15181b';
/** Apple's icon corner, as a share of the side, for a tile drawn on a page. */
const CORNER = 230;

const BODY = 'M301 480C301 479 301 479 301 479C301 478 301 478 301 477C301 476 301 476 301 475C301 474 301 474 301 474C301 473 301 473 301 472C301 471 301 471 301 468C301 459 302 452 302 449C304 377 311 342 331 315L334 311C343 300 356 295 374 295C381 295 390 296 402 298C405 298 430 303 432 303C481 312 511 311 542 301C573 292 598 275 633 242C634 241 637 239 646 230C646 230 646 230 646 229C653 223 657 220 659 218C668 209 675 203 682 198C698 187 711 184 727 189L728 189L729 190C759 201 781 227 817 288C818 290 820 294 823 300C825 302 825 302 826 303C826 304 826 304 826 305C827 306 827 306 827 306C828 307 828 307 829 309C830 311 830 311 830 312C831 312 831 312 831 313C840 329 846 339 852 347C857 356 867 361 877 360C905 358 929 342 964 301C966 299 973 290 978 284L979 283C979 283 979 283 979 282L980 281L981 280C989 270 998 262 1008 259C1019 256 1028 259 1035 264C1053 278 1060 306 1057 336L1056 338C1044 400 996 461 929 504C918 510 913 523 916 534L966 734C1005 891 915 1027 737 1083C559 1139 419 1076 380 919L331 722C328 709 316 700 303 700C226 703 159 679 120 633L118 631C101 608 95 579 104 558C113 535 134 531 158 540L159 541C159 540 158 540 159 540L160 541C161 541 161 541 161 541L163 542C166 543 166 543 170 544C175 546 178 547 180 547C232 564 261 563 286 546C293 541 298 533 299 525C300 513 300 501 301 480ZM301 480ZM980 281Z';
const EYE_PATHS = 'M630 755L645 813C649 831 639 851 621 857C603 862 585 852 581 833L552 716C547 698 558 678 575 673C593 667 611 678 616 696ZM821 694L834 748C840 771 827 795 805 802C783 809 761 796 755 773L728 666C722 643 736 619 758 612C779 605 802 618 808 641Z';

/**
 * The app icon as SVG, for files and pictures. Its clip and shading carry
 * `id`, so two drawn in one document keep their own.
 * @param {{ id: string, size?: number, className?: string, quote?: string }} options
 * @returns {string}
 */
export function logoTile({ id, size, className = 'lasso-logo', quote = '"' }) {
  const q = (value) => `${quote}${value}${quote}`;
  const sized = size ? ` width=${q(size)} height=${q(size)}` : '';
  const named = className ? ` class=${q(className)}` : '';
  return `<svg${named} xmlns=${q('http://www.w3.org/2000/svg')} viewBox=${q('0 0 1024 1024')}${sized} aria-hidden=${q('true')}>`
    + `<defs><clipPath id=${q(`${id}-tile`)}><rect width=${q(1024)} height=${q(1024)} rx=${q(CORNER)}/></clipPath>`
    + `<linearGradient id=${q(`${id}-lit`)} gradientUnits=${q('userSpaceOnUse')} x1=${q(37)} y1=${q(352)} x2=${q(1227)} y2=${q(972)}>`
    + `<stop offset=${q('.5')} stop-color=${q('#fff')}/><stop offset=${q(1)} stop-color=${q(SHADE)}/></linearGradient></defs>`
    + `<g clip-path=${q(`url(#${id}-tile)`)}><rect width=${q(1024)} height=${q(1024)} fill=${q(INK)}/>`
    + `<path fill=${q(`url(#${id}-lit)`)} d=${q(BODY)}/><path fill=${q(EYES)} d=${q(EYE_PATHS)}/></g></svg>`;
}

/**
 * The app icon as a picture carried in the page. A picture rather than inline
 * paths: its drawing's numbers never read as the page's text, which holds
 * only what was shared.
 */
export const LOGO_DATA_URI = `data:image/svg+xml;base64,${Buffer.from(logoTile({ id: 'logo', className: '' })).toString('base64')}`;

/** The tab icon is the same picture. */
export const LOGO_FAVICON = LOGO_DATA_URI;

/**
 * The logo as an image at a size in CSS pixels.
 * @param {number} size
 * @returns {string}
 */
export function logoImage(size) {
  return `<img class="lasso-logo" src="${LOGO_DATA_URI}" width="${size}" height="${size}" alt="">`;
}
