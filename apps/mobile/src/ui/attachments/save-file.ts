import { Directory, FileMode } from 'expo-file-system';
import { SaveCleanupError, saveOriginal, type FileAccess, type SaveDestination } from '../../core/attachments/file-preview';

function filename(path: string): string {
  const name = (path.split(/[\\/]/).filter(Boolean).pop() || 'download').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 200).trim();
  return !name || name === '.' || name === '..' ? 'download' : name;
}

/** Android의 SAF 폴더 선택 뒤 새 문서에 원본 바이트를 쓴다. */
export function saveSessionFile(access: FileAccess, path: string, signal: AbortSignal): Promise<'saved' | 'cancelled'> {
  return saveOriginal({ access, signal, choose: async () => {
    let directory: Directory;
    try {
      directory = await Directory.pickDirectoryAsync();
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'ERR_PICKER_CANCELLED') return null;
      throw error;
    }
    return async (): Promise<SaveDestination> => {
      const file = directory.createFile(filename(path), 'application/octet-stream');
      try {
        // WritableStream이 write 오류로 errored가 되면 abort가 네이티브 핸들을 닫지 않을 수 있어 직접 소유한다.
        const handle = file.open(FileMode.WriteOnly);
        let closed = false;
        const close = () => { if (!closed) { handle.close(); closed = true; } };
        return {
          write: chunk => handle.writeBytes(chunk),
          close: async () => { close(); },
          discard: async () => { try { close(); } catch { /* 삭제는 닫기 실패 뒤에도 시도한다. */ } file.delete(); },
        };
      } catch (error) {
        try { file.delete(); } catch { throw new SaveCleanupError(); }
        throw error;
      }
    };
  } });
}
