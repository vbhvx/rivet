import { SignJWT, jwtVerify } from "jose";

const key = (secret: string) => new TextEncoder().encode(secret);

/** Session token: subject = user id, `sid` = server-side session id (revocable). */
export const signToken = (secret: string, userId: number, sid: string) =>
  new SignJWT({ sid }).setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId)).setIssuedAt().setExpirationTime("7d")
    .sign(key(secret));

export async function verifyToken(secret: string, token: string): Promise<{ userId: number; sid: string }> {
  const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
  if (payload.purpose || typeof payload.sid !== "string") throw new Error("not a session token");
  return { userId: Number(payload.sub), sid: payload.sid };
}

/** Short-lived single-purpose token (e.g. pending MFA, OAuth state). Never usable as a session. */
export const signPurposeToken = (secret: string, purpose: string, claims: Record<string, unknown>, ttl: string) =>
  new SignJWT({ ...claims, purpose }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(ttl).sign(key(secret));

export async function verifyPurposeToken(secret: string, token: string, purpose: string) {
  const { payload } = await jwtVerify(token, key(secret), { algorithms: ["HS256"] });
  if (payload.purpose !== purpose) throw new Error("wrong token purpose");
  return payload;
}
