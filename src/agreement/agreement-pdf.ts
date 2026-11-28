/**
 * The signed agreement as a PDF that a person can read and print.
 * Owner: lead.
 *
 * Each page is drawn on a canvas with the phone's own fonts, which shape Thai
 * correctly (vowels and tone marks), and the pages are wrapped in a small
 * PDF as images, so no PDF library or embedded font is needed. The PDF also
 * carries the signed record text in its document information, so Chirp's
 * "Check a record" accepts the PDF file itself, and a QR code of the record is
 * printed on the page.
 */
import QRCode from "qrcode";
import { exportRecord, keyLabel, matchCode } from "./crypto";
import { getLang } from "./lang";
import { findRedFlags, formatRate } from "./red-flags";
import { formatBaht, formatDate } from "./render";
import { interestFromTerms } from "./schedule";
import { agreementSummary } from "./summary";
import { dayFromUnixSeconds, dueDays, toHex, totalRepaid } from "./types";
import type { Bilingual, Lang, SignedAgreement } from "./types";

/* ---------- A minimal PDF of JPEG pages ---------- */

export interface PdfPage {
  /** JPEG bytes of the whole page. */
  jpeg: Uint8Array;
  /** Pixel size of the JPEG. */
  width: number;
  height: number;
}

/** A4 in PDF points. */
const PAGE_WIDTH_PT = 595.28;
const PAGE_HEIGHT_PT = 841.89;

/** A PDF hex string holding UTF-16BE text, so Thai titles work. */
function pdfText(text: string): string {
  let hex = "FEFF";
  for (let i = 0; i < text.length; i += 1) hex += text.charCodeAt(i).toString(16).padStart(4, "0").toUpperCase();
  return `<${hex}>`;
}

/**
 * Writes a PDF with one full-page JPEG per page. `record` (the signed record
 * line) goes into the document information as plain text, where Check a
 * record finds it.
 */
export function writeImagePdf(pages: PdfPage[], info: { title: string; record: string }): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: string | Array<string | Uint8Array>) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    for (const part of typeof body === "string" ? [body] : body) push(part);
    push("\nendobj\n");
  };

  push("%PDF-1.4\n%âãÏÓ\n");
  const pageIds = pages.map((_, i) => 4 + i * 3);
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  object(3, `<< /Title ${pdfText(info.title)} /Subject (${info.record}) /Keywords (${info.record}) /Creator (Chirp) >>`);
  pages.forEach((page, i) => {
    const pageId = pageIds[i];
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    object(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH_PT} ${PAGE_HEIGHT_PT}] /Resources << /XObject << /Im${i} ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    const content = `q ${PAGE_WIDTH_PT} 0 0 ${PAGE_HEIGHT_PT} 0 0 cm /Im${i} Do Q`;
    object(contentId, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    object(imageId, [
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
      page.jpeg,
      "\nendstream",
    ]);
  });
  const total = 4 + pages.length * 3;
  const xref = length;
  let table = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let id = 1; id < total; id += 1) table += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${total} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/* ---------- The words on the page ---------- */

const W = {
  title: { th: "สัญญากู้ยืมเงิน", en: "Loan agreement" },
  badge: { th: "✓ ลงนามแล้วทั้งสองฝ่าย", en: "✓ Signed by both people" },
  lender: { th: "ผู้ให้กู้", en: "Lender" },
  borrower: { th: "ผู้กู้", en: "Borrower" },
  amount: { th: "จำนวนเงินที่ยืม", en: "Amount lent" },
  interest: { th: "ดอกเบี้ยรวม", en: "Total interest" },
  total: { th: "ยอดที่ต้องคืนทั้งหมด", en: "Total to repay" },
  payments: { th: "การผ่อนชำระ", en: "Repayments" },
  cost: { th: "ต้นทุนจริงต่อปี", en: "Real yearly cost" },
  lateFee: { th: "ค่าปรับจ่ายล่าช้า", en: "Late fee" },
  madeOn: { th: "วันที่ทำสัญญา", en: "Agreed on" },
  code: { th: "รหัสยืนยัน", en: "Match code" },
  schedule: { th: "ตารางการชำระเงิน", en: "Payment schedule" },
  number: { th: "งวดที่", en: "No." },
  due: { th: "วันครบกำหนด", en: "Due date" },
  each: { th: "จำนวนเงิน", en: "Amount" },
  note: { th: "ข้อควรระวัง", en: "Please note" },
  check: { th: "วิธีตรวจสอบสัญญานี้", en: "How to check this agreement" },
  checkHow: {
    th: "เปิด Chirp → ตรวจสอบบันทึก → เลือกไฟล์นี้ หรือสแกน QR นี้ ถ้ามีใครแก้ไขสัญญา การตรวจสอบจะไม่ผ่าน",
    en: "Open Chirp → Check a record → choose this file, or scan this QR code. If anyone changes the agreement, the check fails.",
  },
  checkLimit: {
    th: "การตรวจสอบยืนยันว่าสัญญาไม่ถูกแก้ไขและลงนามโดยโทรศัพท์ทั้งสองเครื่อง แต่ไม่ได้ยืนยันตัวตนของบุคคล",
    en: "The check shows the agreement is unchanged and signed by both phones. It doesn't prove who the people are.",
  },
  agreementNo: { th: "เลขที่สัญญา", en: "Agreement number" },
  phones: { th: "รหัสโทรศัพท์", en: "Phone codes" },
} satisfies Record<string, Bilingual>;

/** "28 พ.ย. 2569 เวลา 15:04 น." / "28 Nov 2026, 15:04 Thailand time" from Unix seconds. */
function signedAt(seconds: number, lang: Lang): string {
  const local = seconds + 7 * 3_600; // Thailand is UTC+7 all year.
  const day = dayFromUnixSeconds(local);
  const minutes = Math.floor((local % 86_400) / 60);
  const time = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  return lang === "th" ? `${formatDate(day, "th")} เวลา ${time} น.` : `${formatDate(day, "en")}, ${time} Thailand time`;
}

/** The facts shown in the table at the top. */
export function agreementFacts(agreement: SignedAgreement, lang: Lang): Array<[string, string]> {
  const t = agreement.terms;
  const pick = (text: Bilingual) => text[lang];
  const { totalInterest, realYearlyRate } = interestFromTerms(t);
  const repayments = t.instalments === 1
    ? pick({ th: `ครั้งเดียว ${formatBaht(t.perInstalment)}`, en: `once, ${formatBaht(t.perInstalment)}` })
    : pick({
        th: `${t.instalments} งวด งวดละ ${formatBaht(t.perInstalment)} ทุก ${t.daysBetween} วัน`,
        en: `${t.instalments} payments of ${formatBaht(t.perInstalment)}, every ${t.daysBetween} days`,
      });
  return [
    [pick(W.lender), t.lenderName],
    [pick(W.borrower), t.borrowerName],
    [pick(W.amount), formatBaht(t.amount)],
    [pick(W.interest), formatBaht(Math.max(0, Math.round(totalInterest)))],
    [pick(W.total), formatBaht(totalRepaid(t))],
    [pick(W.payments), repayments],
    [pick(W.cost), pick({ th: `ประมาณ ${formatRate(realYearlyRate)} ต่อปี`, en: `about ${formatRate(realYearlyRate)} a year` })],
    [pick(W.lateFee), t.lateFee === 0
      ? pick({ th: "ไม่มี", en: "None" })
      : pick({ th: `${formatBaht(t.lateFee)} ต่องวดที่จ่ายล่าช้า`, en: `${formatBaht(t.lateFee)} per late payment` })],
    [pick(W.madeOn), signedAt(t.createdAt, lang)],
    [pick(W.code), matchCode(agreement.termsBytes)],
  ];
}

/** chirp-agreement-YYYY-MM-DD-<borrower>.pdf, safe on every phone. */
export function agreementPdfName(agreement: SignedAgreement): string {
  const day = new Date(dayFromUnixSeconds(agreement.terms.createdAt + 7 * 3_600) * 86_400_000).toISOString().slice(0, 10);
  const borrower = agreement.terms.borrowerName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().replace(/\s+/g, "-").slice(0, 40) || "borrower";
  return `chirp-agreement-${day}-${borrower}.pdf`;
}

/* ---------- Drawing ---------- */

const PX_W = 1240; // A4 at 150 dpi
const PX_H = 1754;
const MARGIN = 96;
const BOTTOM = 120;
const FONT = '"Noto Sans Thai", "Thonburi", "Sarabun", "Leelawadee UI", system-ui, -apple-system, "Segoe UI", sans-serif';
const INK = "#1c2321";
const MUTED = "#5c6460";
const GREEN = "#1f8a4c";
const LINE = "#d9d3c7";

/** Breaks text into words; Thai has no spaces, so it needs a word segmenter where available. */
function words(text: string, lang: Lang): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (l: string, o: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
  if (Segmenter) return Array.from(new Segmenter(lang === "th" ? "th" : "en", { granularity: "word" }).segment(text), (part) => part.segment);
  return text.split(/(\s+)/);
}

class Pages {
  readonly canvases: HTMLCanvasElement[] = [];
  ctx!: CanvasRenderingContext2D;
  y = 0;

  constructor(private readonly lang: Lang) {
    this.add();
  }

  add(): void {
    const canvas = document.createElement("canvas");
    canvas.width = PX_W;
    canvas.height = PX_H;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This browser can't draw the PDF.");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, PX_W, PX_H);
    ctx.textBaseline = "top";
    this.canvases.push(canvas);
    this.ctx = ctx;
    this.y = MARGIN;
  }

  /** Starts a new page if `height` more pixels don't fit. */
  room(height: number): void {
    if (this.y + height > PX_H - BOTTOM) this.add();
  }

  font(size: number, weight = 400): void {
    this.ctx.font = `${weight} ${size}px ${FONT}`;
  }

  /** Wraps text into lines no wider than `width`. */
  lines(text: string, width: number): string[] {
    const out: string[] = [];
    let line = "";
    for (const word of words(text, this.lang)) {
      const next = line + word;
      // Never start a line with punctuation.
      const punctuation = /^[,.;:!?)\]…»”’]/.test(word);
      if (line && !punctuation && this.ctx.measureText(next).width > width) {
        out.push(line.trimEnd());
        line = word.trimStart();
      } else {
        line = next;
      }
    }
    if (line.trim()) out.push(line.trimEnd());
    return out;
  }

  /** Writes wrapped text and moves down. */
  text(text: string, options: { size: number; weight?: number; color?: string; x?: number; width?: number; gap?: number }): void {
    const { size, weight = 400, color = INK, x = MARGIN, width = PX_W - MARGIN - x, gap = 0 } = options;
    this.font(size, weight);
    const lineHeight = Math.round(size * 1.55);
    for (const line of this.lines(text, width)) {
      this.room(lineHeight);
      this.ctx.fillStyle = color;
      this.ctx.fillText(line, x, this.y);
      this.y += lineHeight;
    }
    this.y += gap;
  }

  rule(color = LINE): void {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(MARGIN, this.y, PX_W - MARGIN * 2, 2);
    this.y += 2;
  }
}

async function qrCanvas(record: string): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  await QRCode.toCanvas(canvas, record, { errorCorrectionLevel: "M", margin: 1, width: 300 });
  return canvas;
}

/** Draws every page of the agreement. */
async function drawAgreement(agreement: SignedAgreement, lang: Lang): Promise<HTMLCanvasElement[]> {
  const pick = (text: Bilingual) => text[lang];
  const t = agreement.terms;
  const pages = new Pages(lang);
  const ctx = () => pages.ctx;

  // Title band
  pages.text(pick(W.title), { size: 64, weight: 800 });
  pages.font(30, 700);
  const badge = pick(W.badge);
  const badgeWidth = ctx().measureText(badge).width + 48;
  ctx().fillStyle = "#e7f4ec";
  ctx().fillRect(MARGIN, pages.y, badgeWidth, 56);
  ctx().fillStyle = GREEN;
  ctx().fillText(badge, MARGIN + 24, pages.y + 10);
  pages.y += 80;
  pages.text(pick(agreementSummary(t)), { size: 32, gap: 28 });

  // Key facts
  const labelWidth = 380;
  for (const [label, value] of agreementFacts(agreement, lang)) {
    pages.font(30, 400);
    const valueLines = pages.lines(value, PX_W - MARGIN * 2 - labelWidth);
    const rowHeight = Math.max(1, valueLines.length) * 46 + 24;
    pages.room(rowHeight);
    const top = pages.y;
    ctx().fillStyle = MUTED;
    pages.font(28, 600);
    ctx().fillText(label, MARGIN, top + 12);
    ctx().fillStyle = INK;
    pages.font(30, label === pick(W.code) ? 800 : 500);
    valueLines.forEach((line, i) => ctx().fillText(line, MARGIN + labelWidth, top + 12 + i * 46));
    pages.y = top + rowHeight;
    pages.rule();
  }
  pages.y += 40;

  // Payment schedule
  const header = () => {
    pages.room(64);
    ctx().fillStyle = "#f1ede4";
    ctx().fillRect(MARGIN, pages.y, PX_W - MARGIN * 2, 60);
    pages.font(28, 700);
    ctx().fillStyle = INK;
    ctx().fillText(pick(W.number), MARGIN + 20, pages.y + 14);
    ctx().fillText(pick(W.due), MARGIN + 200, pages.y + 14);
    const amountLabel = pick(W.each);
    ctx().fillText(amountLabel, PX_W - MARGIN - 20 - ctx().measureText(amountLabel).width, pages.y + 14);
    pages.y += 60;
  };
  pages.room(140);
  pages.text(pick(W.schedule), { size: 40, weight: 800, gap: 12 });
  header();
  dueDays(t).forEach((day, i) => {
    if (pages.y + 52 > PX_H - BOTTOM) {
      pages.add();
      header();
    }
    pages.font(30, 500);
    ctx().fillStyle = INK;
    ctx().fillText(String(i + 1), MARGIN + 20, pages.y + 12);
    ctx().fillText(formatDate(day, lang), MARGIN + 200, pages.y + 12);
    const amount = formatBaht(t.perInstalment);
    ctx().fillText(amount, PX_W - MARGIN - 20 - ctx().measureText(amount).width, pages.y + 12);
    pages.y += 52;
    pages.rule("#ece7dc");
  });
  pages.y += 40;

  // Red flags
  const flags = findRedFlags(t, t.createdAt);
  if (flags.length > 0) {
    pages.room(120);
    pages.text(pick(W.note), { size: 36, weight: 800, color: "#9b2c1f", gap: 8 });
    for (const flag of flags) pages.text(`⚠ ${pick(flag)}`, { size: 28, color: "#7a2418", gap: 10 });
    pages.y += 30;
  }

  // How to check, with the QR code
  const record = exportRecord(agreement);
  const qr = await qrCanvas(record);
  pages.room(Math.max(qr.height + 80, 560));
  const boxTop = pages.y;
  pages.y = boxTop + 28;
  const textWidth = PX_W - MARGIN * 2 - qr.width - 80;
  pages.text(pick(W.check), { size: 34, weight: 800, x: MARGIN + 28, width: textWidth, gap: 8 });
  pages.text(pick(W.checkHow), { size: 26, x: MARGIN + 28, width: textWidth, gap: 8 });
  pages.text(pick(W.checkLimit), { size: 22, color: MUTED, x: MARGIN + 28, width: textWidth, gap: 8 });
  pages.text(`${pick(W.agreementNo)}: ${toHex(t.agreementId)}`, { size: 22, color: MUTED, x: MARGIN + 28, width: textWidth });
  pages.text(`${pick(W.phones)}: ${pick(W.lender)} ${keyLabel(agreement.lenderKey)} · ${pick(W.borrower)} ${keyLabel(agreement.borrowerKey)}`, { size: 22, color: MUTED, x: MARGIN + 28, width: textWidth });
  // Size the box to whichever is taller, the text or the QR code.
  const boxHeight = Math.max(pages.y - boxTop + 24, qr.height + 48);
  ctx().strokeStyle = LINE;
  ctx().lineWidth = 3;
  ctx().strokeRect(MARGIN, boxTop, PX_W - MARGIN * 2, boxHeight);
  ctx().drawImage(qr, PX_W - MARGIN - qr.width - 24, boxTop + 24);
  pages.y = boxTop + boxHeight;

  // Footers
  const count = pages.canvases.length;
  pages.canvases.forEach((canvas, i) => {
    const c = canvas.getContext("2d")!;
    c.font = `400 22px ${FONT}`;
    c.fillStyle = MUTED;
    c.textBaseline = "top";
    const left = lang === "th" ? `Chirp · ${pick(W.title)} · ${toHex(t.agreementId)}` : `Chirp · ${pick(W.title)} · ${toHex(t.agreementId)}`;
    const right = lang === "th" ? `หน้า ${i + 1} จาก ${count}` : `Page ${i + 1} of ${count}`;
    c.fillText(left, MARGIN, PX_H - 72);
    c.fillText(right, PX_W - MARGIN - c.measureText(right).width, PX_H - 72);
  });
  return pages.canvases;
}

function canvasJpeg(canvas: HTMLCanvasElement): Uint8Array {
  const base64 = canvas.toDataURL("image/jpeg", 0.92).replace(/^data:image\/jpeg;base64,/, "");
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/** The agreement as a PDF, in the phone's chosen language. */
export async function buildAgreementPdf(agreement: SignedAgreement, lang: Lang = getLang()): Promise<Blob> {
  const canvases = await drawAgreement(agreement, lang);
  const pdf = writeImagePdf(
    canvases.map((canvas) => ({ jpeg: canvasJpeg(canvas), width: canvas.width, height: canvas.height })),
    { title: `${W.title[lang]} · ${agreement.terms.lenderName} → ${agreement.terms.borrowerName}`, record: exportRecord(agreement) },
  );
  return new Blob([pdf.slice().buffer as ArrayBuffer], { type: "application/pdf" });
}

/** Saves the PDF to the phone (a download, or the share sheet on iPhone). */
export async function downloadAgreementPdf(agreement: SignedAgreement): Promise<void> {
  const blob = await buildAgreementPdf(agreement);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = agreementPdfName(agreement);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
