import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { isPublicAddress, publicFetch } from "../../src/server/auth/netguard.js";
import { isAllowedRedirect, redirectMatches } from "../../src/server/auth/oauth.js";
import { AuthStore } from "../../src/server/auth/store.js";
import { normalizeInstanceUrl, userTimezone } from "../../src/server/auth/vikunja-login.js";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("redirect URIs", () => {
  it("allows https, loopback http and app schemes only", () => {
    expect(isAllowedRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirect("http://localhost:3118/callback")).toBe(true);
    expect(isAllowedRedirect("http://127.0.0.1/cb")).toBe(true);
    expect(isAllowedRedirect("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(true);
    expect(isAllowedRedirect("http://evil.example/cb")).toBe(false);
    expect(isAllowedRedirect("javascript:alert(1)")).toBe(false);
    expect(isAllowedRedirect("https://claude.ai/cb#frag")).toBe(false);
  });

  it("matches exactly, ignoring only the port of loopback redirects", () => {
    expect(redirectMatches("http://127.0.0.1:1234/callback", "http://127.0.0.1:5678/callback")).toBe(true);
    expect(redirectMatches("http://127.0.0.1/callback", "http://127.0.0.1/other")).toBe(false);
    expect(redirectMatches("https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback/")).toBe(false);
    expect(redirectMatches("https://a.example:443/cb", "https://a.example:8443/cb")).toBe(false);
  });
});

describe("network guard", () => {
  it("classifies addresses", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(isPublicAddress(a), a).toBe(false);
    }
    for (const a of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"]) expect(isPublicAddress(a), a).toBe(true);
  });

  it("refuses private IP literals and names that resolve to private addresses", async () => {
    await expect(publicFetch("http://127.0.0.1:3457/")).rejects.toThrow(/private or reserved/);
    await expect(publicFetch("http://[::1]:3457/")).rejects.toThrow(/private or reserved/);
    await expect(publicFetch("http://localhost:3457/api/v1/info")).rejects.toThrow(/private or reserved/);
  });
});

describe("instance address and timezone", () => {
  it("normalizes what users type", () => {
    expect(normalizeInstanceUrl("vikunja.example.com")).toBe("https://vikunja.example.com");
    expect(normalizeInstanceUrl(" https://tasks.example.com/api/v1/ ")).toBe("https://tasks.example.com");
    expect(normalizeInstanceUrl("http://10.0.0.5:3456")).toBe("http://10.0.0.5:3456");
    expect(() => normalizeInstanceUrl("https://user:pw@x.example")).toThrow(/user name/);
    expect(() => normalizeInstanceUrl("")).toThrow();
  });

  it("uses the Vikunja timezone only when it is set and valid", () => {
    expect(userTimezone("Europe/Warsaw")).toBe("Europe/Warsaw");
    expect(userTimezone("GMT")).toBeNull();
    expect(userTimezone("Not/AZone")).toBeNull();
    expect(userTimezone(undefined)).toBeNull();
  });
});

describe("store", () => {
  it("encrypts Vikunja tokens, hashes OAuth tokens, rotates refresh tokens and survives a reload", () => {
    const dir = mkdtempSync(join(tmpdir(), "vmcp-store-"));
    dirs.push(dir);
    const store = new AuthStore(dir);
    const enc = store.encrypt("tk_secret");
    expect(enc).not.toContain("tk_secret");
    expect(store.decrypt(enc)).toBe("tk_secret");
    store.addGrant({ id: "g1", clientId: "c1", vikunjaUrl: "https://v.example", tokenEnc: enc, vikunjaTokenId: 1, user: { id: 1, username: "u", name: "u" }, timezone: null, created: Date.now(), lastUsed: Date.now() });
    const t = store.issueTokens("g1", "c1", "https://m.example/mcp", "vikunja", 3600, 86400);

    const reloaded = new AuthStore(dir);
    expect(reloaded.findToken(t.access, "access")?.grantId).toBe("g1");
    expect(reloaded.decrypt(reloaded.getGrant("g1")!.tokenEnc)).toBe("tk_secret");
    const raw = JSON.stringify(reloaded);
    expect(raw).not.toContain(t.access);
    expect(statSync(join(dir, "oauth.json")).mode & 0o777).toBe(0o600);

    expect(reloaded.rotateRefresh(t.refresh)).toBeUndefined();
    expect(reloaded.findToken(t.refresh, "refresh")).toBeUndefined();
    expect(reloaded.wasRotated(t.refresh)).toBe("g1");
    reloaded.revokeGrant("g1");
    expect(reloaded.findToken(t.access, "access")).toBeUndefined();
  });
});
