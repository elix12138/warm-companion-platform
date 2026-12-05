import type { LearnedAdjustment, PersonalityProfile, ProfileOverride } from "@warm/contracts";

const keys = ["gentle", "humor", "proactive", "detail"] as const;
const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

/** 默认人格、当前用户学习修正、当前用户显式覆盖按字段合并。 */
export function mergeEffectiveProfile(
  defaults: PersonalityProfile,
  learned: LearnedAdjustment = {},
  override: ProfileOverride = {}
): PersonalityProfile {
  return Object.fromEntries(
    keys.map((key) => [key, clamp(override[key] ?? defaults[key] + (learned[key] ?? 0))])
  ) as unknown as PersonalityProfile;
}
