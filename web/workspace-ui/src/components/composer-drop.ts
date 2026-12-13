// Edge hides the files until drop. During dragover it exposes only the offered types.
export function fileDrag(data: DataTransfer) {
  return data.types.includes('Files') || Array.from(data.items).some(item => item.kind === 'file');
}

// Read the drag data synchronously, before the browser revokes access. FileList
// and items normally refer to the same files, so never concatenate them.
export function droppedAttachments(data: DataTransfer): File[] | undefined {
  if (data.files.length) return Array.from(data.files);
  if (fileDrag(data)) {
    return Array.from(data.items).flatMap(item => {
      const file = item.kind === 'file' && item.getAsFile();
      return file ? [file] : [];
    });
  }

  // A web image may carry only HTML and a URL. Read embedded bytes in an inert
  // template without navigating, inserting markup or fetching a remote URL.
  const html = data.getData('text/html');
  if (!html) return;
  const template = document.createElement('template');
  template.innerHTML = html;
  const image = template.content.querySelector('img');
  if (!image || template.content.textContent?.trim()) return;
  const source = image.getAttribute('src') ?? '';
  const prefix = /^data:image\/(png|jpeg|webp|gif);base64,/i.exec(source);
  if (!prefix) return [];
  const format = prefix[1].toLowerCase();
  try {
    const bytes = Uint8Array.from(atob(source.slice(prefix[0].length)), ch => ch.charCodeAt(0));
    return bytes.length ? [new File([bytes], 'image.' + format, { type: 'image/' + format })] : [];
  } catch {
    return [];
  }
}
