import { clerkMiddleware } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";

export default clerkMiddleware(
  async (auth, request) => {
    const path = request.nextUrl.pathname;
    if (
      path.startsWith("/api/") ||
      path === "/" ||
      path === "/privacy" ||
      path === "/terms" ||
      path === "/invite" ||
      /^\/(login|signup)(\/|$)/.test(path)
    )
      return;

    const { userId, sessionId } = await auth();
    if (!sessionId || !userId)
      return NextResponse.redirect(new URL("/login", request.url));
  },
  () => ({
    frontendApiProxy: {
      enabled: (requestUrl) => {
        const origin = process.env.APP_URL;
        const proxy = process.env.NEXT_PUBLIC_CLERK_PROXY_URL;
        return (
          origin === "https://cetldnew.vercel.app" &&
          proxy === `${origin}/__clerk` &&
          requestUrl.origin === origin
        );
      },
    },
    jwtKey: process.env.CLERK_JWT_KEY,
    authorizedParties: process.env.APP_URL
      ? [new URL(process.env.APP_URL).origin]
      : undefined,
  }),
);

export const config = {
  matcher: [
    "/((?!api/|_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|webmanifest)).*)",
    "/api/v1/:path*",
    "/api/health",
    "/__clerk/:path*",
  ],
};
