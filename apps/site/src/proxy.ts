// Next 16 runs this as the request proxy (formerly middleware). Clerk needs it
// to read the session on every request; the team pages are protected here so a
// signed-out visitor is sent to sign in and back, not shown an empty page.
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";

const isPrivate = createRouteMatcher(["/team(.*)", "/cli-login(.*)", "/invite(.*)"]);

export default clerkMiddleware(async (auth, req) => {
  if (isPrivate(req)) await auth.protect();
});

export const config = {
  matcher: ["/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)", "/(api|trpc)(.*)"],
};
