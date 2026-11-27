// First-launch entry screen: a dark cone fades in from the top edge, the company logo and the
// pet's name stagger in inside it, a portal opens under the name and the pet drops out
// (main.ts runs the drop), then everything but the pet fades away.
import fontUrl from "./assets/drugulin-clm-bold.woff2"; // Culmus project, GPL + font exception
import logoUrl from "./assets/rival-logo.svg";
import { theme } from "./config";

const I = {
  topPadPx: 56, // window top → logo
  titleMaxPx: 95, // title font size cap (also limited by window width)
  logoWidth: 0.2, // logo width as a fraction of the title's width: a small mark, the title is the star
  logoGapPx: 12, // logo → title
  portalGapPx: 70, // title baseline area → portal center
  coneBelowPortalPx: 110, // cone extends this far past the portal
  coneBlurPx: 42, // edge softness of the cone
  coneArc: 0.42, // depth of the arc-shaped bottom edge, as a fraction of the base half-width
  // timings (seconds from start)
  coneIn: 0, coneInSec: 0.8,
  logoIn: 0.45, textInSec: 0.7,
  titleIn: 0.75, letterStaggerSec: 0.045,
  portalAt: 2.3, // main.ts opens the portal + drops the pet here
  fadeOutAt: 2.75, fadeOutSec: 0.8,
};

export interface Intro {
  /** Window-x of the portal's center (under the middle of the title). */
  portalX: number;
  /** Window-y of the portal's center (just under the title). */
  portalY: number;
  /** Seconds from now until the portal should open. */
  portalInSec: number;
}

export async function startIntro(): Promise<Intro> {
  const font = new FontFace("Drugulin CLM", `url(${fontUrl})`, { weight: "700" });
  try {
    document.fonts.add(await font.load());
  } catch (e) {
    console.error("intro font failed to load", e);
  }

  const W = window.innerWidth;
  const cx = W / 2;
  const root = document.createElement("div");
  root.className = "intro";
  root.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:0;";
  document.body.prepend(root); // below the pet/portal canvases

  const content = document.createElement("div");
  content.style.cssText =
    `position:absolute;left:0;right:0;top:${I.topPadPx}px;display:flex;flex-direction:column;align-items:center;`;
  const logo = document.createElement("img");
  logo.src = logoUrl;
  logo.alt = "";
  logo.style.cssText = `display:block;height:auto;margin-bottom:${I.logoGapPx}px;`;
  const title = document.createElement("div");
  const size = Math.round(Math.min(I.titleMaxPx, W * 0.063));
  title.style.cssText =
    `font-family:"Drugulin CLM",serif;font-weight:700;font-size:${size}px;line-height:1;color:#fff;letter-spacing:-0.05em;white-space:nowrap;direction:rtl;`;
  // split by grapheme so Hebrew vowel marks (nikud) stay attached to their letter
  const graphemes = [...new Intl.Segmenter("he", { granularity: "grapheme" }).segment(theme.intro.title)].map((g) => g.segment);
  const letters = graphemes.map((ch) => {
    const s = document.createElement("span");
    s.textContent = ch;
    s.style.display = "inline-block";
    title.appendChild(s);
    return s;
  });
  content.append(logo, title);
  root.appendChild(content);

  // size the logo off the title's real width, then measure where things ended up
  const titleW = title.getBoundingClientRect().width;
  logo.style.width = `${Math.round(titleW * I.logoWidth)}px`;
  await logo.decode().catch(() => {});
  const titleBottom = title.getBoundingClientRect().bottom;
  const portalY = titleBottom + I.portalGapPx;

  // the cone: apex above the screen, clipped by the top edge, opening downward to an elliptical base
  const coneH = portalY + I.coneBelowPortalPx;
  const topHalf = titleW * 0.42;
  const baseHalf = Math.max(titleW * 0.82, topHalf + 160);
  const baseRy = baseHalf * I.coneArc;
  const bottom = coneH + baseRy; // lowest point of the arc
  const blur = I.coneBlurPx;
  const svgNS = "http://www.w3.org/2000/svg";
  // A spotlight, inverted: dense at the top edge, thinning toward the arc-shaped bottom where it
  // dissolves into the desktop. A heavily blurred outer cone plus a darker, narrower core gives the
  // falloff. Shapes start well above the window so the blur never lightens the top edge.
  // (CSS blur, not an SVG feGaussianBlur: large SVG blurs render with hard clipped edges.)
  const layer = (top: number, base: number, ry: number, blurPx: number, stops: [number, number][]) => {
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(W));
    svg.setAttribute("height", String(bottom));
    svg.style.cssText = `position:absolute;left:0;top:0;overflow:visible;filter:blur(${blurPx}px);`;
    const id = `intro-cone-${blurPx}`;
    svg.innerHTML = `
      <defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${bottom}">
        ${stops.map(([o, a]) => `<stop offset="${o}" stop-color="#05050a" stop-opacity="${a}"/>`).join("")}
      </linearGradient></defs>
      <path fill="url(#${id})" d="M ${cx - top} ${-blur * 4} L ${cx + top} ${-blur * 4}
        L ${cx + base} ${coneH} A ${base} ${ry} 0 0 1 ${cx - base} ${coneH} Z"/>`;
    return svg;
  };
  const coneEl = document.createElement("div");
  coneEl.style.cssText = "position:absolute;inset:0;transform-origin:50% 0;";
  coneEl.append(
    layer(topHalf, baseHalf, baseRy, blur, [[0, 0.9], [0.55, 0.72], [1, 0.18]]),
    layer(topHalf * 0.6, baseHalf * 0.62, baseRy * 0.62, blur * 0.6, [[0, 0.55], [1, 0]]),
  );
  root.prepend(coneEl);

  // choreography
  const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
  const ms = (s: number) => s * 1000;
  coneEl.animate(
    [{ opacity: 0, transform: "scaleY(0.82)" }, { opacity: 1, transform: "scaleY(1)" }],
    { delay: ms(I.coneIn), duration: ms(I.coneInSec), easing: ease, fill: "both" },
  );
  const rise = [
    { opacity: 0, transform: "translateY(12px)", filter: "blur(6px)" },
    { opacity: 1, transform: "translateY(0)", filter: "blur(0)" },
  ];
  logo.animate(rise, { delay: ms(I.logoIn), duration: ms(I.textInSec), easing: ease, fill: "both" });
  letters.forEach((s, i) =>
    s.animate(rise, { delay: ms(I.titleIn + i * I.letterStaggerSec), duration: ms(I.textInSec), easing: ease, fill: "both" }));
  root
    .animate([{ opacity: 1 }, { opacity: 0 }], { delay: ms(I.fadeOutAt), duration: ms(I.fadeOutSec), easing: "ease-in-out", fill: "both" })
    .finished.then(() => root.remove());

  return { portalX: cx, portalY, portalInSec: I.portalAt };
}
