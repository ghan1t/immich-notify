import { ImmichError } from './client';

// Use fixed messages: raw SDK/network errors can contain headers or response bodies.
export function immichFailureReason(cause: unknown): string {
  if (cause instanceof ImmichError) return `Upstream HTTP ${cause.status}.`;
  const code = (cause as NodeJS.ErrnoException | null)?.code;
  switch (code) {
    case 'IMMICH_PUBLIC_ADDRESS': return 'Blocked: the configured address or a DNS result is public; Immich must resolve only to private LAN addresses.';
    case 'ENOTFOUND': return 'DNS lookup found no address for the Immich hostname.';
    case 'EAI_AGAIN': return 'Temporary DNS lookup failure.';
    case 'ECONNREFUSED': return 'Connection refused by the Immich host/port.';
    case 'ETIMEDOUT': return 'Immich connection or response timed out.';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH': return 'Immich host/network is unreachable from this container or process.';
    case 'ECONNRESET': return 'Immich connection was reset.';
    case 'CERT_HAS_EXPIRED':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'ERR_TLS_CERT_ALTNAME_INVALID': return 'TLS certificate validation failed for the Immich server.';
    case 'IMMICH_RESPONSE_LIMIT': return 'Immich response exceeded the size limit.';
    default: return 'Unexpected connection failure or invalid Immich response.';
  }
}
