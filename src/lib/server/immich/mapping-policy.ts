interface MappingActor { email: string; isAdmin: boolean }
export class MappingDenied extends Error {}

export async function authorizeMapping(actor: MappingActor, target: string, immichUserId: string | null,
  verify: (id: string, email: string) => Promise<boolean>) {
  if (!actor.isAdmin && target !== actor.email) throw new MappingDenied('Only administrators can change another user’s mapping.');
  // Self-service verifies account ownership in every authentication mode.
  if (!actor.isAdmin && immichUserId && (!actor.email || !await verify(immichUserId, actor.email))) {
    throw new MappingDenied('This Immich ID could not be verified against your login email. Ask an administrator to set the mapping if the emails differ.');
  }
}
