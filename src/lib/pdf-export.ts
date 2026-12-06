import { PDF_STYLE, PDF_TEXT, fill } from "./pdf-layout";

/**
 * Builds the recipient's PDF in the browser: every page is drawn on a canvas
 * (device Chinese fonts, so nothing to embed) and the pages are wrapped into a
 * real PDF file. Works the same on phones, in-app browsers and desktops.
 */

const PAGE_W = 1240; // A4 at 150 dpi
const PAGE_H = 1754;
const MM = PAGE_W / 210;
const PT = 150 / 72;
const FONT = `system-ui, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif`;

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Greedy character wrapping (works for Chinese; keeps explicit line breaks). */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const ch of Array.from(para)) {
      if (line && ctx.measureText(line + ch).width > maxWidth) {
        lines.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

type Assets = { bg: HTMLImageElement | null; logo: HTMLImageElement | null; art: HTMLImageElement | null };

export async function buildInboxPdf(name: string, messages: { w: string }[]): Promise<Blob> {
  const [bg, logo, art] = await Promise.all([
    loadImage(PDF_STYLE.backgroundImage),
    loadImage(PDF_STYLE.logoImage),
    loadImage(PDF_STYLE.headerImage),
  ]);
  const assets: Assets = { bg, logo, art };
  const vars = { name, count: messages.length };

  const canvas = document.createElement("canvas");
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas_unavailable");

  const sideMargin = 14 * MM;
  const noteFont = PDF_STYLE.noteFontPt * PT;
  const lineH = noteFont * 1.55;
  const padX = 4 * MM;
  const padY = 3.2 * MM;
  const gap = 3.2 * MM;
  const textW = PAGE_W - sideMargin * 2 - padX * 2;

  const headerTop = 12 * MM;
  const headerH = 20 * MM;
  const titleBaseline = headerTop + headerH + 6 * MM + 15 * PT;
  const contentTop = titleBaseline + 5 * MM;
  const footerBaseline = PAGE_H - 11 * MM;
  const contentBottom = footerBaseline - 10 * PT - 8 * MM;

  // Measure every note once.
  ctx.font = `400 ${noteFont}px ${FONT}`;
  const notes = messages.map((m) => {
    const lines = wrap(ctx, m.w, textW);
    return { lines, h: lines.length * lineH + padY * 2 };
  });

  // Fill each page until the next note no longer fits.
  const pages: { lines: string[]; h: number }[][] = [];
  let current: { lines: string[]; h: number }[] = [];
  let y = contentTop;
  for (const n of notes) {
    if (current.length > 0 && y + n.h > contentBottom) {
      pages.push(current);
      current = [];
      y = contentTop;
    }
    current.push(n);
    y += n.h + gap;
  }
  if (current.length) pages.push(current);
  if (pages.length === 0) pages.push([]);

  const jpegs: Uint8Array[] = [];
  for (const pageNotes of pages) {
    drawPage(ctx, assets, pageNotes, {
      vars, sideMargin, noteFont, lineH, padX, padY, gap,
      headerTop, headerH, titleBaseline, contentTop, footerBaseline,
    });
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.92));
    if (!blob) throw new Error("jpeg_failed");
    jpegs.push(new Uint8Array(await blob.arrayBuffer()));
  }
  return assemblePdf(jpegs, fill(PDF_TEXT.fileName, vars));
}

type Layout = {
  vars: Record<string, string | number>;
  sideMargin: number; noteFont: number; lineH: number; padX: number; padY: number; gap: number;
  headerTop: number; headerH: number; titleBaseline: number; contentTop: number; footerBaseline: number;
};

function drawPage(
  ctx: CanvasRenderingContext2D,
  a: Assets,
  notes: { lines: string[]; h: number }[],
  L: Layout,
) {
  // Background (cover) or plain white.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);
  if (a.bg) {
    const s = Math.max(PAGE_W / a.bg.width, PAGE_H / a.bg.height);
    const w = a.bg.width * s;
    const h = a.bg.height * s;
    ctx.drawImage(a.bg, (PAGE_W - w) / 2, (PAGE_H - h) / 2, w, h);
  }

  ctx.textBaseline = "alphabetic";

  // Header: logo + title on the left, artwork on the right.
  const headerMid = L.headerTop + L.headerH / 2;
  let textX = L.sideMargin;
  if (a.logo) {
    const h = 14 * MM;
    const w = (a.logo.width / a.logo.height) * h;
    ctx.drawImage(a.logo, L.sideMargin, headerMid - h / 2, w, h);
    textX += w + 3.5 * MM;
  }
  let rightEdge = PAGE_W - L.sideMargin;
  if (a.art) {
    const h = L.headerH;
    const w = (a.art.width / a.art.height) * h;
    ctx.drawImage(a.art, rightEdge - w, L.headerTop, w, h);
    rightEdge -= w + 6 * MM;
  }
  const headerText = fill(PDF_TEXT.headerLeft, L.vars);
  let hf = 10 * PT;
  ctx.font = `600 ${hf}px ${FONT}`;
  while (ctx.measureText(headerText).width > rightEdge - textX && hf > 12) {
    hf -= 1;
    ctx.font = `600 ${hf}px ${FONT}`;
  }
  ctx.fillStyle = PDF_STYLE.headerTextColor;
  ctx.fillText(headerText, textX, headerMid + hf * 0.35);

  // Title row.
  ctx.fillStyle = PDF_STYLE.titleTextColor;
  ctx.font = `700 ${15 * PT}px ${FONT}`;
  ctx.textAlign = "left";
  ctx.fillText(fill(PDF_TEXT.title, L.vars), L.sideMargin, L.titleBaseline);
  ctx.font = `500 ${11 * PT}px ${FONT}`;
  ctx.textAlign = "right";
  ctx.fillText(fill(PDF_TEXT.count, L.vars), PAGE_W - L.sideMargin, L.titleBaseline);

  // Notes.
  ctx.textAlign = "left";
  let y = L.contentTop;
  for (const n of notes) {
    ctx.fillStyle = PDF_STYLE.noteBackground;
    roundRect(ctx, L.sideMargin, y, PAGE_W - L.sideMargin * 2, n.h, 2.5 * MM);
    ctx.fill();
    ctx.fillStyle = PDF_STYLE.textColor;
    ctx.font = `400 ${L.noteFont}px ${FONT}`;
    n.lines.forEach((line, i) => {
      ctx.fillText(line, L.sideMargin + L.padX, y + L.padY + L.lineH * i + L.lineH * 0.72);
    });
    y += n.h + L.gap;
  }

  // Footer, fixed at the bottom of every page.
  ctx.fillStyle = PDF_STYLE.textColor;
  ctx.font = `400 ${10 * PT}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.fillText(fill(PDF_TEXT.footerCenter, L.vars), PAGE_W / 2, L.footerBaseline);
  ctx.textAlign = "left";
}

/* ---------------------------- minimal PDF writer ---------------------------- */

function assemblePdf(pages: Uint8Array[], title: string): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (b: Uint8Array | string) => {
    const bytes = typeof b === "string" ? enc.encode(b) : b;
    chunks.push(bytes);
    size += bytes.length;
  };
  const startObj = (n: number) => {
    offsets[n] = size;
    push(`${n} 0 obj\n`);
  };

  const wPt = 595.28;
  const hPt = 841.89;
  const total = 3 + pages.length * 3;
  const hexTitle = "FEFF" + Array.from(title).map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("").toUpperCase();

  push("%PDF-1.4\n");
  startObj(1);
  push("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  startObj(2);
  push(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(" ")}] >>\nendobj\n`);
  startObj(3);
  push(`<< /Title <${hexTitle}> /Producer (word-cloud) >>\nendobj\n`);

  pages.forEach((jpeg, i) => {
    const pageObj = 4 + i * 3;
    const contentObj = pageObj + 1;
    const imageObj = pageObj + 2;
    startObj(pageObj);
    push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 ${imageObj} 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`,
    );
    const content = `q ${wPt} 0 0 ${hPt} 0 0 cm /Im0 Do Q`;
    startObj(contentObj);
    push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
    startObj(imageObj);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${PAGE_W} /Height ${PAGE_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    );
    push(jpeg);
    push("\nendstream\nendobj\n");
  });

  const xrefAt = size;
  push(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
  for (let n = 1; n <= total; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  return new Blob(chunks as BlobPart[], { type: "application/pdf" });
}

/** Hands the PDF to the user: share sheet on phones, a download elsewhere. */
export async function deliverPdf(blob: Blob, fileName: string): Promise<void> {
  const safe = fileName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim() || "light";
  const file = new File([blob], `${safe}.pdf`, { type: "application/pdf" });
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (isMobile && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: safe });
      return;
    } catch (err) {
      if ((err as DOMException)?.name === "AbortError") return; // person closed the sheet
      // otherwise fall through to a plain download
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${safe}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}
