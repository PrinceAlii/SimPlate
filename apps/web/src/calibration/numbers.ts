/**
 * Strict parsing for typed coordinates and limits. Returns null instead of guessing. This follows
 * `CalibrationNumberParser` in `apps/ios/SimPlateCore` so both clients accept the same text.
 */

/** An optional sign, digits and one decimal separator. A lone comma counts as a decimal point. */
export function parseDecimal(text: string): number | null {
  let value = text.trim().replaceAll("\u2212", "-");
  if (!value.includes(".") && value.split(",").length === 2) value = value.replace(",", ".");
  let digits = 0;
  let points = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value.charAt(index);
    if (character >= "0" && character <= "9") digits += 1;
    else if (character === ".") {
      points += 1;
      if (points > 1) return null;
    } else if (character === "-" || character === "+") {
      if (index !== 0) return null;
    } else return null;
  }
  if (digits === 0) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function parseLatitude(text: string): number | null {
  const value = parseDecimal(text);
  return value !== null && value >= -90 && value <= 90 ? value : null;
}

export function parseLongitude(text: string): number | null {
  const value = parseDecimal(text);
  return value !== null && value >= -180 && value <= 180 ? value : null;
}

export function parsePositive(text: string): number | null {
  const value = parseDecimal(text);
  return value !== null && value > 0 ? value : null;
}
