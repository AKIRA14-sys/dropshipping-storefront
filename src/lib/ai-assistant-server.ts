import "server-only";
import { isValidBirthday, isValidBirthYear } from "@/lib/ai-assistant";
import { normalizeNigerianState } from "@/lib/shipping";

export { isValidBirthday, isValidBirthYear };

export function normalizeNigerianStateText(raw: string): string {
  return normalizeNigerianState(raw) ? raw.trim() : "";
}
