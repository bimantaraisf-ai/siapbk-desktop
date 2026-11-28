import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, readTextFile, writeFile, writeTextFile } from '@tauri-apps/plugin-fs';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import { isTauriRuntime } from '../db/client';

export interface FileFilter {
  name: string;
  extensions: string[];
}

export async function saveBinaryFile(
  defaultFileName: string,
  data: Uint8Array,
  filter: FileFilter,
): Promise<string | null> {
  if (isTauriRuntime()) {
    const targetPath = await save({
      defaultPath: defaultFileName,
      filters: [filter],
    });
    if (!targetPath) return null;
    await writeFile(targetPath, data);
    return targetPath;
  }

  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const blob = new Blob([copy.buffer]);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = defaultFileName;
  link.click();
  URL.revokeObjectURL(url);
  return defaultFileName;
}

export async function saveTextFile(
  defaultFileName: string,
  text: string,
  filter: FileFilter,
): Promise<string | null> {
  if (isTauriRuntime()) {
    const targetPath = await save({
      defaultPath: defaultFileName,
      filters: [filter],
    });
    if (!targetPath) return null;
    await writeTextFile(targetPath, text);
    return targetPath;
  }

  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = defaultFileName;
  link.click();
  URL.revokeObjectURL(url);
  return defaultFileName;
}

export async function pickAndReadBinaryFile(
  filter: FileFilter,
): Promise<{ name: string; data: Uint8Array } | null> {
  if (isTauriRuntime()) {
    const selected = await open({ multiple: false, filters: [filter] });
    if (!selected || Array.isArray(selected)) return null;
    const data = await readFile(selected);
    const name = selected.split(/[/\\]/).pop() ?? selected;
    return { name, data };
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = filter.extensions.map((e) => `.${e}`).join(',');
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      const buf = await file.arrayBuffer();
      resolve({ name: file.name, data: new Uint8Array(buf) });
    };
    input.click();
  });
}

export async function pickAndReadTextFile(
  filter: FileFilter,
): Promise<{ name: string; text: string } | null> {
  if (isTauriRuntime()) {
    const selected = await open({ multiple: false, filters: [filter] });
    if (!selected || Array.isArray(selected)) return null;
    const text = await readTextFile(selected);
    const name = selected.split(/[/\\]/).pop() ?? selected;
    return { name, text };
  }

  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = filter.extensions.map((e) => `.${e}`).join(',');
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      resolve({ name: file.name, text: await file.text() });
    };
    input.click();
  });
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await openUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function openLocalPath(filePath: string): Promise<void> {
  if (isTauriRuntime()) {
    await openPath(filePath);
  }
}

export async function imageFileToPngDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Gagal membaca gambar logo sekolah.'));
      el.src = objectUrl;
    });
    const maxDim = 256;
    const scale = Math.min(1, maxDim / Math.max(img.width || maxDim, img.height || maxDim));
    const width = Math.max(1, Math.round((img.width || maxDim) * scale));
    const height = Math.max(1, Math.round((img.height || maxDim) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Pengolah gambar tidak tersedia.');
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
