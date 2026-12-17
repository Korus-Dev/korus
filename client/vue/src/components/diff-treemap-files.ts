import { classifyFile, type FileKind } from '@workspace/core/file-kind';

export type FileStat = { key: string; fullPath: string; addedLines: number; removedLines: number };
export type MapFileScope = 'all' | 'existing' | 'new';
export type MapFile = FileStat & { name: string; kind: FileKind; weight: number; isNew: boolean };

export function diffTreemapFiles(files: readonly FileStat[]): MapFile[] {
  const byPath = new Map<string, MapFile>();
  for (const file of files) {
    // The preview key starts with the parsed Git change type. A staged addition
    // stays new even if the same path also has unstaged edits.
    const isNew = file.key.startsWith('AddedFile:');
    const existing = byPath.get(file.fullPath);
    if (existing) {
      existing.isNew ||= isNew;
      existing.addedLines += file.addedLines;
      existing.removedLines += file.removedLines;
      existing.weight += file.addedLines + file.removedLines;
    } else byPath.set(file.fullPath, { ...file, isNew, name: file.fullPath.split('/').at(-1)!, kind: classifyFile(file.fullPath), weight: file.addedLines + file.removedLines });
  }
  return [...byPath.values()].sort((a, b) => b.weight - a.weight || a.fullPath.localeCompare(b.fullPath));
}
