export interface PickedDocumentResult {
  canceled: boolean;
  uri?: string;
  name?: string;
  size?: number;
}

export interface FileReaderAdapter {
  readBytes(uri: string): Promise<Uint8Array>;
  readText(uri: string): Promise<string>;
}

/**
 * Uses the Expo SDK 58 class-based File API (`new File(uri).bytes()` / `.text()`).
 * Avoids deprecated root `readAsStringAsync` which throws at runtime on SDK 58.
 */
export function createExpoFileReaderAdapter(): FileReaderAdapter {
  return {
    async readBytes(uri: string): Promise<Uint8Array> {
      const fs = await import('expo-file-system');
      const file = new fs.File(uri);
      const data = await file.bytes();
      return data instanceof Uint8Array ? data : new Uint8Array(data);
    },
    async readText(uri: string): Promise<string> {
      const fs = await import('expo-file-system');
      const file = new fs.File(uri);
      return file.text();
    },
  };
}

export async function pickCardioDocument(): Promise<PickedDocumentResult> {
  const picker = await import('expo-document-picker');
  const res = await picker.getDocumentAsync({
    type: ['application/gpx+xml', 'application/octet-stream', 'text/xml', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (res.canceled || !res.assets || res.assets.length === 0) {
    return { canceled: true };
  }
  const asset = res.assets[0];
  if (!asset) {
    return { canceled: true };
  }
  return {
    canceled: false,
    uri: asset.uri,
    name: asset.name,
    size: asset.size,
  };
}
