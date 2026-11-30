import { createPlanVariants, parseTab } from './indoor.js';

const maxSide = 4096;
const maxPng = 4 * 1024 * 1024;

// Read dimensions from the header so huge BMPs can be decoded straight to a smaller bitmap.
async function headerSize(file) {
  const view = new DataView(await file.slice(0, 32).arrayBuffer());
  if (view.byteLength >= 26 && view.getUint16(0) === 0x424d) {
    return { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
  }
  if (view.byteLength >= 24 && view.getUint32(0) === 0x89504e47) return { width: view.getUint32(16), height: view.getUint32(20) };
  return null;
}

function bmpBlob(context, width, height) {
  const stride = Math.ceil(width * 3 / 4) * 4;
  const bytes = new Uint8Array(54 + stride * height);
  const header = new DataView(bytes.buffer);
  header.setUint16(0, 0x424d);
  header.setUint32(2, bytes.length, true);
  header.setUint32(10, 54, true);
  header.setUint32(14, 40, true);
  header.setInt32(18, width, true);
  header.setInt32(22, -height, true);
  header.setUint16(26, 1, true);
  header.setUint16(28, 24, true);
  header.setUint32(34, stride * height, true);
  const { data } = context.getImageData(0, 0, width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = (y * width + x) * 4, target = 54 + y * stride + x * 3;
      bytes[target] = data[source + 2];
      bytes[target + 1] = data[source + 1];
      bytes[target + 2] = data[source];
    }
  }
  return new Blob([bytes], { type: 'image/bmp' });
}

async function encode(file, bmp = false) {
  let size = await headerSize(file);
  let bitmap;
  if (size?.width && size?.height) {
    const scale = Math.min(1, maxSide / Math.max(size.width, size.height));
    bitmap = await createImageBitmap(file, scale < 1
      ? { resizeWidth: Math.round(size.width * scale), resizeHeight: Math.round(size.height * scale), resizeQuality: 'high' } : {});
  } else {
    bitmap = await createImageBitmap(file);
    size = { width: bitmap.width, height: bitmap.height };
    const scale = Math.min(1, maxSide / Math.max(size.width, size.height));
    if (scale < 1) {
      const resized = await createImageBitmap(bitmap, { resizeWidth: Math.round(size.width * scale),
        resizeHeight: Math.round(size.height * scale), resizeQuality: 'high' });
      bitmap.close();
      bitmap = resized;
    }
  }
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#FFFFFF';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0);
  const output = { imageWidth: bitmap.width, imageHeight: bitmap.height, ...size };
  bitmap.close();
  let blob = bmp ? bmpBlob(context, canvas.width, canvas.height) : await canvas.convertToBlob({ type: 'image/png' });
  if (!bmp && blob.size > maxPng) blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: .9 });
  return { ...output, image: new FileReaderSync().readAsDataURL(blob) };
}

self.onmessage = async ({ data: { tab, image, markerFiles, replacement } }) => {
  try {
    const parsedTab = replacement ? undefined : parseTab(await tab.text());
    let encoded;
    try {
      encoded = await encode(image, replacement);
    } catch {
      throw new Error(`${image.name} could not be decoded as an image.`);
    }
    if (replacement) self.postMessage(encoded);
    else self.postMessage(await createPlanVariants({ tab: parsedTab, ...encoded }, markerFiles));
  } catch (error) {
    self.postMessage({ error: error.message || 'The floor plan could not be read.' });
  }
};
