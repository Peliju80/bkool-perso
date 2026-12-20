// Fenêtre flottante : un petit tableau de bord dessiné dans une vidéo « image dans l'image ».
// Elle reste au-dessus des autres applis ; tant qu'elle est ouverte, Chrome considère la page comme affichée.
const W = 640;
const H = 360;
let canvas, ctx, video;
let onChange = () => {};

export const pipAvailable = () =>
  !!document.pictureInPictureEnabled && "captureStream" in HTMLCanvasElement.prototype;
export const pipOpen = () => !!video && document.pictureInPictureElement === video;
export const onPipChange = (fn) => { onChange = fn; };

/** d = { main, label, left: [valeur, unité], right: [valeur, unité], foot, paused } */
export function drawPip(d) {
  if (!ctx) return;
  ctx.fillStyle = "#111214";
  ctx.fillRect(0, 0, W, H);
  const text = (s, x, y, size, color, align = "center", weight = 800) => {
    ctx.font = `${weight} ${size}px system-ui, Roboto, sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(s, x, y, W - 30);
  };
  text(d.label, W / 2, 42, 32, "#9a9ea6", "center", 600);
  text(d.main, W / 2, 178, d.main.length > 5 ? 136 : 160, d.paused ? "#9a9ea6" : "#ffd400");
  text(d.left[0], W * 0.27, 264, 72, "#f2f2f0");
  text(d.left[1], W * 0.27, 298, 28, "#9a9ea6", "center", 500);
  text(d.right[0], W * 0.73, 264, 72, "#f2f2f0");
  text(d.right[1], W * 0.73, 298, 28, "#9a9ea6", "center", 500);
  text(d.foot, W / 2, 342, 30, "#f2f2f0", "center", 600);
}

export async function togglePip(data) {
  if (pipOpen()) return document.exitPictureInPicture();
  if (!video) {
    canvas = Object.assign(document.createElement("canvas"), { width: W, height: H });
    ctx = canvas.getContext("2d");
    video = Object.assign(document.createElement("video"), { muted: true, playsInline: true });
    video.srcObject = canvas.captureStream();
    video.addEventListener("enterpictureinpicture", () => onChange(true));
    video.addEventListener("leavepictureinpicture", () => { video.pause(); onChange(false); });
  }
  drawPip(data);
  await video.play();
  await video.requestPictureInPicture();
}
