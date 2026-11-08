import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

export async function middleware(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // If Supabase isn't configured yet, let all requests through
  if (!supabaseUrl || !supabaseAnonKey) {
    return NextResponse.next();
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    supabaseUrl,
    supabaseAnonKey,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Helper to preserve refreshed cookies across redirects
  const redirectWithCookies = (targetUrl: URL) => {
    const redirectResponse = NextResponse.redirect(targetUrl);
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      redirectResponse.cookies.set(cookie.name, cookie.value, cookie);
    });
    return redirectResponse;
  };

  const { pathname, searchParams } = request.nextUrl;

  // Scheduled jobs (Vercel Cron) authenticate with CRON_SECRET in the route itself
  if (pathname.startsWith('/api/cron/')) {
    return NextResponse.next();
  }

  // Public routes — no auth required
  const publicRoutes = ['/login', '/set-password', '/reset-password'];
  const isPublicRoute = publicRoutes.some((route) => pathname.startsWith(route));

  // Refresh the session and verify the login.
  // - Login pages and "/" (rarely visited): full server check with getUser(), so a deleted,
  //   deactivated or signed-out user is NOT bounced back to /dashboard (avoids a redirect loop).
  // - All other pages: getClaims() verifies the JWT locally with the project's public signing
  //   key (no network round trip to Supabase Auth). The pages themselves still call getUser()
  //   for the full check and send revoked users to /login.
  let user: unknown = null;
  if (isPublicRoute || pathname === '/') {
    const { data } = await supabase.auth.getUser();
    user = data.user;
  } else {
    const { data: claimsData } = await supabase.auth.getClaims();
    user = claimsData?.claims ?? null;
  }

  // If error or deactivated parameter is present on login, do not redirect to dashboard
  const hasErrorParam = searchParams.has('error') || searchParams.has('deactivated');

  // If not logged in and trying to access a protected route → redirect to login
  if (!user && !isPublicRoute) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return redirectWithCookies(url);
  }

  // If logged in and trying to access auth pages (and no error param) → redirect to dashboard
  if (user && isPublicRoute && !hasErrorParam) {
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard';
    return redirectWithCookies(url);
  }

  // Root "/" → redirect to dashboard (or login)
  if (pathname === '/') {
    const url = request.nextUrl.clone();
    url.pathname = user ? '/dashboard' : '/login';
    return redirectWithCookies(url);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
