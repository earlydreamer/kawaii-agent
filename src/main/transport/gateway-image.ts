import { nativeImage } from "electron";
import { MAX_IMAGE_BYTES, isSupportedImageType, type ImageAttachment } from "../../shared/protocol";

export function prepareGatewayImage(image: ImageAttachment) {
  const invalid = () => new Error("유효한 PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어요.");
  if (!image || !isSupportedImageType(image.mimeType) || typeof image.dataUrl !== "string"
    || image.dataUrl.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) throw invalid();
  const prefix = `data:${image.mimeType};base64,`;
  if (!image.dataUrl.startsWith(prefix)) throw invalid();
  const contentBase64 = image.dataUrl.slice(prefix.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(contentBase64)) throw invalid();
  const bytes = Buffer.from(contentBase64, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.length !== image.size) throw invalid();
  const browserFormat = image.mimeType === "image/gif" || image.mimeType === "image/webp";
  let previewUrl: string | undefined;
  if (browserFormat) {
    // Electron nativeImage decodes PNG/JPEG only. Chromium makes the preview;
    // retain the original GIF/WebP bytes for the official upload.
    const signature = image.mimeType === "image/gif"
      ? /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii"))
      : bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
    if (!signature) throw invalid();
    if (typeof image.previewDataUrl === "string" && image.previewDataUrl.length < 270_000
      && image.previewDataUrl.startsWith("data:image/jpeg;base64,")) {
      const preview = nativeImage.createFromBuffer(Buffer.from(image.previewDataUrl.slice(23), "base64"));
      if (!preview.isEmpty() && preview.getSize().width <= 320 && preview.getSize().height <= 320) previewUrl = image.previewDataUrl;
    }
  } else {
    const decoded = nativeImage.createFromBuffer(bytes);
    if (decoded.isEmpty()) throw invalid();
    const size = decoded.getSize();
    const thumbnail = decoded.resize(size.width >= size.height ? { width: Math.min(size.width, 320) } : { height: Math.min(size.height, 320) }).toJPEG(75);
    if (thumbnail.length <= 200_000) previewUrl = `data:image/jpeg;base64,${thumbnail.toString("base64")}`;
  }
  const ext = image.mimeType === "image/jpeg" ? "jpg" : image.mimeType.slice(6);
  return { contentBase64, filename: `attachment.${ext}`, name: typeof image.name === "string" ? image.name.slice(0, 200) : `이미지.${ext}`,
    previewUrl };
}

export type GatewayImage = ReturnType<typeof prepareGatewayImage>;
