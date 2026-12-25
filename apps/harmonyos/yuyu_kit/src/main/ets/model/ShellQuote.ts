// Quotes for the shell of the computer a folder is on, told by the path's form.

export function isWindowsPath(folder: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(folder) || folder.startsWith('\\\\');
}

function quotePosix(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
}

function quoteWindows(arg: string): string {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '""')}"`;
}

export function quoteForFolder(arg: string, folder: string): string {
  return isWindowsPath(folder) ? quoteWindows(arg) : quotePosix(arg);
}
