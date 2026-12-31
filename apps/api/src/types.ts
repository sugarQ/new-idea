import type { User } from '@prisma/client';
import type { MembershipTier } from '@forgestride/shared-types';

export interface AuthenticatedUser {
  id: string;
  membershipTier: MembershipTier;
  row: User;
}

export interface AppVariables {
  requestId: string;
  clientIp: string;
  authUser: AuthenticatedUser;
}

export interface AppEnvContext {
  Variables: AppVariables;
}
