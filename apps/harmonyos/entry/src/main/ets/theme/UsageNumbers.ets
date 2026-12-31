// Use only for isolated figures. Dates, names and numbers in prose keep the system face.
const FIGURE = 'Outfit-SemiBold';
const AXIS = 'Outfit-Regular';

export function registerUsageNumbers(context: UIContext): void {
  const fonts = context.getFont();
  try {
    fonts.registerFont({ familyName: FIGURE, familySrc: $rawfile('fonts/outfit-semibold.ttf') });
    fonts.registerFont({ familyName: AXIS, familySrc: $rawfile('fonts/outfit-regular.ttf') });
  } catch {
    // Text resolves a missing family through the platform fallback.
  }
}

export function usageNumberFont(axis: boolean = false): string {
  return (axis ? AXIS : FIGURE) + ', sans-serif';
}

export function usageTracking(size: number): number {
  return -0.025 * size;
}
