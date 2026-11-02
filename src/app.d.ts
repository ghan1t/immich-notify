declare global {
  const __LOCAL_AUTH__: boolean;
  namespace App {
    interface Locals {
      accessIdentity?: import('./lib/server/auth/access').AccessIdentity;
      localEmail?: string;
      isAdmin?: boolean;
    }
  }
}
export {};
