import { coarseKey } from "../src/client-key";
import { clientHash, mintSession } from "../src/session-token";

export const SECRET = "test-session-secret";
export const ORIGIN = "https://demo.undrd.app";
export const ALLOWED_ORIGINS = "https://demo.undrd.app,http://localhost:*";

/** A name the Worker will accept, issued to `network`. */
export async function signedName(network = "203.0.113.9"): Promise<string> {
  return mintSession(
    SECRET,
    await clientHash(SECRET, network),
    await clientHash(SECRET, coarseKey(network)),
  );
}
