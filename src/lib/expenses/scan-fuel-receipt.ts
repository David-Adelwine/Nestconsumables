import { join } from "node:path";
import sharp from "sharp";
import { createWorker, OEM, PSM } from "tesseract.js";
import { readReceiptFields } from "./receipt-fields";

export async function scanFuelReceipt(photo: Buffer, expectedCurrency: string) {
  let image: Buffer;
  try {
    image = await sharp(photo, { limitInputPixels: 32_000_000 })
      .autoOrient()
      .resize({ width: 2200, height: 2600, fit: "inside", withoutEnlargement: true })
      .greyscale()
      .png()
      .toBuffer();
  } catch {
    return {
      ok: false as const,
      error: "The receipt image could not be read. Retake it or choose another JPEG, PNG, or WebP photo.",
    };
  }

  const language = expectedCurrency === "XOF" ? "fra" : "eng";
  const langPath = join(process.cwd(), "node_modules", "@tesseract.js-data", language, "4.0.0_best_int");
  const worker = await createWorker(language, OEM.LSTM_ONLY, {
    langPath,
    cacheMethod: "none",
    errorHandler: (error: unknown) => console.error("Fuel receipt OCR worker failed.", error),
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    const { data } = await Promise.race([
      worker.recognize(image),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Fuel receipt scan timed out.")), 20_000);
      }),
    ]);
    return readReceiptFields(data.text, data.confidence, expectedCurrency);
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
  }
}
