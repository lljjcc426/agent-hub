export function changeLocalFile(root: string, path: string, revision: string, to: string | null | undefined, maxBytes: number):
  { moved: string; path: string; revision: string } | { deleted: string }
