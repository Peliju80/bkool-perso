// Petits graphiques SVG (une seule série), avec lecture au doigt ou à la souris.
const NS = "http://www.w3.org/2000/svg";
const COLOR = "#3987e5";
const SURFACE = "#1b1d21";
const GRID = "#2b2e34";
const M = { top: 14, right: 14, bottom: 24, left: 40 };
const H = 190;

function el(tag, attrs, text) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
}
function niceTicks(max) {
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
  const out = [];
  for (let v = 0; v < max + step * 0.999; v += step) out.push(v);
  return out;
}

/**
 * pts = [{ x (nombre), y, tip: [valeur, libellé] }] ; opts = { type: line|bar, xTicks: [{ x, text }], dots, label }
 * Le dessin est refait à la bonne largeur quand la boîte change de taille.
 */
export function chart(box, pts, opts = {}) {
  box._ro?.disconnect();
  let lastW = 0;
  const draw = () => {
    const W = box.clientWidth;
    if (!W || W === lastW) return;
    lastW = W;
    const bar = opts.type === "bar";
    const ticks = niceTicks(Math.max(1, ...pts.map((p) => p.y)));
    const yMax = ticks.at(-1);
    const iw = W - M.left - M.right;
    const ih = H - M.top - M.bottom;
    const x0 = Math.min(...pts.map((p) => p.x));
    const x1 = Math.max(...pts.map((p) => p.x));
    const slot = iw / pts.length;
    const X = bar ? (x) => M.left + (x + 0.5) * slot
      : (x) => (x1 === x0 ? M.left + iw / 2 : M.left + ((x - x0) / (x1 - x0)) * iw);
    const Y = (y) => M.top + ih - (y / yMax) * ih;
    const svg = el("svg", { width: W, height: H, role: "img", "aria-label": opts.label ?? "", tabindex: 0 });
    const txt = { fill: "#9a9ea6", "font-size": 11 };
    for (const t of ticks) {
      svg.append(el("line", { x1: M.left, x2: W - M.right, y1: Y(t), y2: Y(t), stroke: GRID }));
      svg.append(el("text", { ...txt, x: M.left - 6, y: Y(t) + 4, "text-anchor": "end" }, String(t).replace(".", ",")));
    }
    let lastRight = -Infinity;
    for (const t of opts.xTicks ?? []) {
      const cx = X(t.x);
      const half = t.text.length * 3.1;
      const at = Math.max(half, Math.min(W - half, cx));
      if (at - half < lastRight + 8) continue;
      lastRight = at + half;
      svg.append(el("text", { ...txt, x: at, y: H - 6, "text-anchor": "middle" }, t.text));
    }
    const marks = [];
    if (bar) {
      const bw = Math.min(24, slot - 2);
      for (const p of pts) {
        const h = (p.y / yMax) * ih;
        const r = Math.min(4, h, bw / 2);
        const l = X(p.x) - bw / 2, b = M.top + ih;
        const m = el("path", { d: `M${l},${b}V${b - h + r}Q${l},${b - h} ${l + r},${b - h}H${l + bw - r}Q${l + bw},${b - h} ${l + bw},${b - h + r}V${b}Z`, fill: COLOR });
        marks.push(m);
        svg.append(m);
      }
    } else {
      svg.append(el("path", {
        d: pts.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(""),
        fill: "none", stroke: COLOR, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round",
      }));
      if (opts.dots) for (const p of pts) svg.append(el("circle", { cx: X(p.x), cy: Y(p.y), r: 5, fill: COLOR, stroke: SURFACE, "stroke-width": 2 }));
      if (opts.dots) {
        const p = pts.at(-1);
        svg.append(el("text", { x: Math.min(X(p.x), W - 24), y: Y(p.y) - 11, "text-anchor": "middle", fill: "#f2f2f0", "font-size": 13, "font-weight": 700 }, Math.round(p.y)));
      }
    }
    const cross = el("line", { y1: M.top, y2: M.top + ih, stroke: "#9a9ea6", visibility: "hidden" });
    const dot = el("circle", { r: 5, fill: COLOR, stroke: SURFACE, "stroke-width": 2, visibility: "hidden" });
    if (!bar) svg.append(cross, dot);
    const tip = Object.assign(document.createElement("div"), { className: "tip", hidden: true });
    const val = document.createElement("b");
    const lab = document.createElement("span");
    tip.append(val, lab);
    let at = -1;
    const show = (i) => {
      at = Math.max(0, Math.min(pts.length - 1, i));
      const p = pts[at];
      const cx = X(p.x);
      [val.textContent, lab.textContent] = p.tip;
      tip.hidden = false;
      tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, cx - tip.offsetWidth / 2)) + "px";
      marks.forEach((m, k) => m.setAttribute("opacity", k === at ? 1 : 0.55));
      for (const [k, v] of [["x1", cx], ["x2", cx], ["visibility", "visible"]]) cross.setAttribute(k, v);
      for (const [k, v] of [["cx", cx], ["cy", Y(p.y)], ["visibility", "visible"]]) dot.setAttribute(k, v);
    };
    const hide = () => {
      at = -1;
      tip.hidden = true;
      marks.forEach((m) => m.removeAttribute("opacity"));
      cross.setAttribute("visibility", "hidden");
      dot.setAttribute("visibility", "hidden");
    };
    const pick = (e) => {
      const px = e.clientX - svg.getBoundingClientRect().left;
      let best = 0;
      pts.forEach((p, i) => { if (Math.abs(X(p.x) - px) < Math.abs(X(pts[best].x) - px)) best = i; });
      show(best);
    };
    svg.addEventListener("pointermove", pick);
    svg.addEventListener("pointerdown", pick);
    svg.addEventListener("pointerleave", hide);
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      show(at < 0 ? pts.length - 1 : at + (e.key === "ArrowRight" ? 1 : -1));
    });
    box.replaceChildren(svg, tip);
  };
  box.classList.add("plot");
  box._ro = new ResizeObserver(draw);
  box._ro.observe(box);
  draw();
}
