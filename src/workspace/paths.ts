/**
 * Normalize virtual and imported file paths to safe POSIX forward-slash paths.
 * Rejects empty paths, drive prefixes, and parent-directory traversal ('..').
 */
export function normalizePath(rawPath: string): string {
  const replaced = rawPath.trim().replace(/\\/g, '/');
  if (!replaced) {
    throw new Error('File path cannot be empty.');
  }

  // Reject Windows drive-letter paths (e.g., C:/Windows/...)
  if (/^[a-zA-Z]:/.test(replaced)) {
    throw new Error(`Unsafe absolute path rejected: ${rawPath}`);
  }

  // Collapse duplicate slashes and strip leading slashes / ./ prefixes
  const rawSegments = replaced.split('/').filter((seg) => seg.length > 0 && seg !== '.');
  if (rawSegments.length === 0) {
    throw new Error(`Invalid file path: ${rawPath}`);
  }

  for (const seg of rawSegments) {
    if (seg === '..') {
      throw new Error(`Path traversal rejected: ${rawPath}`);
    }
    if (seg.includes('\0')) {
      throw new Error(`Null byte in path rejected: ${rawPath}`);
    }
  }

  return rawSegments.join('/');
}

export function tryNormalizePath(rawPath: string): string | null {
  try {
    return normalizePath(rawPath);
  } catch {
    return null;
  }
}

export function dirnamePosix(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? '' : path.slice(0, idx);
}

export function basenamePosix(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx === -1 ? path : path.slice(idx + 1);
}
