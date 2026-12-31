// Use only for isolated figures. Dates, names and numbers in prose keep the system face.
const FIGURE = 'Outfit-SemiBold';

export function registerUsageNumbers(context: UIContext): void {
  const fonts = context.getFont();
  try {
    fonts.registerFont({ familyName: FIGURE, familySrc: $rawfile('fonts/outfit-semibold.ttf') });
  } catch {
    // Text resolves a missing family through the platform fallback.
  }
}

export function usageNumberFont(value?: string): string {
  if (value !== undefined && !/[0-9]/.test(value)) return 'sans-serif';
  return FIGURE + ', sans-serif';
}

export function usageTracking(size: number, value?: string): number {
  if (value !== undefined && !/[0-9]/.test(value)) return 0;
  return -0.015 * size;
}
