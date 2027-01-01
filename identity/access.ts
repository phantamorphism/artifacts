// Cloudflare Access signs people in, and adds a token to every request that it lets through.
// https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/
import type { CloudflareAccessOptions, IdentityPlugin, SignIn } from "../types/identity";
import { SignInError } from "../src/sign-in-error";
import { checkToken, keysAt } from "./token";

export function cloudflareAccess({ team, audience }: CloudflareAccessOptions): IdentityPlugin {
  const url = URL.canParse(team) ? new URL(team) : null, here = url?.hostname === "localhost" || url?.hostname === "127.0.0.1"; // a stand-in, for tests
  if (!url || url.origin !== team.replace(/\/$/, "") || !(url.protocol === "https:" || (url.protocol === "http:" && here))) throw new Error(`team is the address of your team at Cloudflare Access, such as https://your-team.cloudflareaccess.com, not "${team}"`);
  const tags = [audience].flat();
  if (!tags.length || tags.some((tag) => typeof tag !== "string" || !tag.trim())) throw new Error("audience is the Audience (AUD) tag of your application in Cloudflare Access. Without it, a token for any other application of your team would count here.");
  const key = keysAt(`${url.origin}/cdn-cgi/access/certs`);
  return {
    issuer: "access",
    signOut: "/cdn-cgi/access/logout",
    async who(request) {
      // Only this header. The cookie with the same token is what a browser sends by itself, also when another page makes it.
      const token = request.headers.get("cf-access-jwt-assertion");
      if (!token) return null;
      const claims = await checkToken(token, { issuer: url.origin, audience: tags, key });
      if (claims.type !== undefined && claims.type !== "app") throw new SignInError("malformed", "This sign-in is for Cloudflare Access itself and not for an application.");
      const custom = claims.custom as { name?: unknown } | undefined, email = claims.email;
      // The token has a name only if the application is set up to pass it on. The ID never comes from the email address.
      const name = typeof custom?.name === "string" && custom.name.trim() ? custom.name : typeof email === "string" ? email.split("@")[0] : undefined;
      return { id: claims.sub, name, until: claims.exp * 1000 };
    },
  };
}

export function fromEnv(env: { ARTIFACTS_ACCESS_TEAM?: string; ARTIFACTS_ACCESS_AUD?: string }): SignIn | undefined {
  const team = env.ARTIFACTS_ACCESS_TEAM?.trim(), audience = (env.ARTIFACTS_ACCESS_AUD ?? "").split(/\s+/).filter(Boolean);
  if (!team && !audience.length) return undefined;
  if (!team || !audience.length) throw new Error("Cloudflare Access needs both ARTIFACTS_ACCESS_TEAM and ARTIFACTS_ACCESS_AUD.");
  return { with: [cloudflareAccess({ team, audience })] };
}
