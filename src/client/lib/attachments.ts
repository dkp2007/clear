export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return reject(new Error('Could not read file.'));
      const commaIndex = reader.result.indexOf(',');
      if (commaIndex === -1) return reject(new Error('Invalid data URL format.'));
      resolve(reader.result.slice(commaIndex + 1));
    };
    reader.onerror = () => reject(new Error('Failed to read the selected file.'));
    reader.readAsDataURL(file);
  });
}

const MAX_IMAGE_DIMENSION = 2000;
const IMAGE_QUALITY = 0.82;

export function compressImage(file: File): Promise<File> {
  return new Promise((resolve) => {
    const sourceUrl = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, MAX_IMAGE_DIMENSION / image.width, MAX_IMAGE_DIMENSION / image.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(sourceUrl);
        resolve(blob ? new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg', lastModified: file.lastModified }) : file);
      }, 'image/jpeg', IMAGE_QUALITY);
    };
    image.onerror = () => { URL.revokeObjectURL(sourceUrl); resolve(file); };
    image.src = sourceUrl;
  });
}

export function fileToTextPreview(file: File): Promise<string | undefined> {
  const textLikeMime = file.type.startsWith('text/') || /(json|xml|csv|markdown|x-yaml|javascript|typescript)/i.test(file.type);
  if (!textLikeMime) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result.slice(0, 12_000).trim() : '';
      resolve(text || undefined);
    };
    reader.onerror = () => resolve(undefined);
    reader.readAsText(file);
  });
}
