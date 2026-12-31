import {
  FREE_TIER_LIMITS,
  canAccessFeature,
  type FeatureKey,
  type MembershipTier,
} from '@forgestride/shared-types';

export { FREE_TIER_LIMITS, canAccessFeature };

export function hasFeatureAccess(tier: MembershipTier, feature: FeatureKey): boolean {
  return canAccessFeature(tier, feature);
}

export function getMaxTemplatesForTier(tier: MembershipTier): number | null {
  return canAccessFeature(tier, 'unlimited_templates') ? null : FREE_TIER_LIMITS.maxTemplates;
}
