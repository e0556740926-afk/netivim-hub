import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false, // Keep the development toolbar from covering mobile dialog actions.
  poweredByHeader: false, // ZAP: X-Powered-By information disclosure
  // Portal pages are pre-rendered from these files; keep them available to the server too.
  outputFileTracingIncludes: { "/portal/[slug]": ["./content/portal/**/*"] },
  images: {
    domains: ["lh3.googleusercontent.com"],
  },
  // Claude MCP connector — OAuth discovery documents (RFC 8414 / RFC 9728).
  async rewrites() {
    return [
      { source: "/.well-known/oauth-authorization-server", destination: "/api/oauth/metadata" },
      { source: "/.well-known/oauth-authorization-server/:path*", destination: "/api/oauth/metadata" },
      { source: "/.well-known/openid-configuration", destination: "/api/oauth/metadata" },
      { source: "/.well-known/oauth-protected-resource", destination: "/api/oauth/resource-metadata" },
      { source: "/.well-known/oauth-protected-resource/:path*", destination: "/api/oauth/resource-metadata" },
    ];
  },
};

export default nextConfig;
