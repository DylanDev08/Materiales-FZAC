import { type NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { getRequestKey, rateLimit, retryAfterHeaders } from "@/lib/utils/rate-limit";
import { isTrustedMutationRequest } from "@/lib/utils/request-security";

type CookieOptions = {
  path?: string;
  maxAge?: number;
  domain?: string;
  sameSite?: "lax" | "strict" | "none";
  secure?: boolean;
  httpOnly?: boolean;
  expires?: Date;
};

function applySecurityHeaders(response: NextResponse, noIndex = false, noStore = false) {
  const isProduction = process.env.NODE_ENV === "production";
  const scriptSources = [
    "script-src 'self' 'unsafe-inline'",
    isProduction ? null : "'unsafe-eval'",
    "https://*.mercadopago.com",
    "https://*.mercadopago.com.ar",
    "https://sdk.mercadopago.com",
    "https://www.gstatic.com",
    "https://accounts.google.com",
    "https://maps.googleapis.com",
    "https://maps.gstatic.com",
    "https://challenges.cloudflare.com"
  ].filter(Boolean).join(" ");

  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self), payment=(self)");
  response.headers.set("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
  response.headers.set("Cross-Origin-Resource-Policy", "same-site");
  response.headers.set("X-Permitted-Cross-Domain-Policies", "none");

  const contentSecurityPolicy = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self' https://*.mercadopago.com https://*.mercadopago.com.ar https://*.supabase.co https://accounts.google.com",
    "script-src-attr 'none'",
    scriptSources,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://*.supabase.co https://lh3.googleusercontent.com https://*.googleusercontent.com https://images.unsplash.com https://res.cloudinary.com https://http2.mlstatic.com https://*.mercadopago.com https://*.mercadopago.com.ar https://*.mitiendanube.com https://*.tiendanube.com https://*.cloudfront.net https://universopinturerias.vtexassets.com https://www.sinteplast.com.ar https://maps.gstatic.com https://maps.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.mercadopago.com https://*.mercadopago.com https://*.mercadopago.com.ar https://maps.googleapis.com https://challenges.cloudflare.com",
    "frame-src 'self' https://*.mercadopago.com https://*.mercadopago.com.ar https://accounts.google.com https://challenges.cloudflare.com",
    "worker-src 'self' blob:",
    "report-uri /api/security/csp-report"
  ].join("; ");

  response.headers.set("Content-Security-Policy-Report-Only", contentSecurityPolicy);
  if (isProduction) {
    response.headers.set("Content-Security-Policy", `${contentSecurityPolicy}; upgrade-insecure-requests`);
    response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  if (noIndex) response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  if (noStore) response.headers.set("Cache-Control", "private, no-store, max-age=0, must-revalidate");
  return response;
}

// Set to false to reopen the storefront, keeping the existing environment override.
const storefrontPaused = process.env.NODE_ENV === "production";
const maintenanceHtml = `<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tienda en mantenimiento | FZAC Materiales</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#151514;color:#faf9f6;font:16px/1.55 system-ui,sans-serif}
main{min-height:100vh;min-height:100svh;display:grid;grid-template-rows:auto 1fr auto;padding:clamp(24px,6vw,88px);background:linear-gradient(90deg,#10100ff5 0%,#10100fe6 41%,#10100f63),url('/fzac-storefront-hero.webp') center/cover}
header{font-weight:900;font-size:24px;letter-spacing:-1px}header span{font-size:13px;letter-spacing:2px;margin-left:10px;color:#ff963d}
section{align-self:center;padding:56px 0;max-width:740px}small{font-weight:700;letter-spacing:2px;color:#ff9d4d;font-size:12px}small:before{content:"";display:inline-block;width:32px;height:3px;background:currentColor;vertical-align:middle;margin-right:12px}
h1{font-size:clamp(38px,6.4vw,86px);line-height:1.04;letter-spacing:-.05em;margin:20px 0 24px;text-wrap:balance}p{max-width:490px;color:#e5e3df;font-size:clamp(17px,1.6vw,21px)}footer{border-top:1px solid #ffffff42;padding-top:18px;color:#ddd;font-size:14px}
@media(max-width:650px){main{background-image:linear-gradient(#121211d9,#121211ec),url('/fzac-storefront-hero.webp')}}
</style></head><body><main><header>FZAC<span>MATERIALES</span></header><section><small>EN MANTENIMIENTO</small><h1>Estamos mejorando la tienda.</h1><p>Por ahora pausamos los pedidos y los pagos online. Volvé a visitarnos más adelante.</p></section><footer>Si ya hiciste un pago, conservá el comprobante y evitá repetirlo.</footer></main></body></html>`;

export async function proxy(request: NextRequest) {
  const rawRequestPath = request.url.split("?", 1)[0] ?? request.url;
  const malformedBackslashPath =
    /%5c/i.test(rawRequestPath) ||
    request.nextUrl.pathname.includes("\\") ||
    /%5c/i.test(request.nextUrl.pathname);

  if (malformedBackslashPath) {
    const url = request.nextUrl.clone();
    url.pathname = request.nextUrl.pathname
      .replace(/%5c/gi, "/")
      .replace(/\\/g, "/")
      .replace(/\/{2,}/g, "/");
    return applySecurityHeaders(NextResponse.redirect(url, 308));
  }

  let response = NextResponse.next({ request });
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const rawAdminPath = process.env.ADMIN_CONSOLE_PATH?.trim() || "/fzac-admin-crs-2026";
  const normalizedAdminPath = rawAdminPath.replace(/^\/+|\/+$/g, "");
  const adminConsolePath = normalizedAdminPath ? `/${normalizedAdminPath}` : "/fzac-admin-crs-2026";
  const isLegacyAdminPath = request.nextUrl.pathname === "/admin" || request.nextUrl.pathname.startsWith("/admin/");
  const maintenanceMode = storefrontPaused || process.env.MAINTENANCE_MODE?.trim().toLowerCase() === "true";
  const isConsolePath = request.nextUrl.pathname === adminConsolePath || request.nextUrl.pathname.startsWith(`${adminConsolePath}/`);
  const isPrivatePagePath = [
    "/cuenta",
    "/checkout",
    "/carrito",
    "/pago",
    "/login",
    "/registro",
    "/recuperar",
    "/restablecer",
    "/seguridad/admin-mfa"
  ].some((path) => request.nextUrl.pathname === path || request.nextUrl.pathname.startsWith(`${path}/`));
  const requiresAuthenticatedPage =
    request.nextUrl.pathname === "/checkout" ||
    request.nextUrl.pathname === "/cuenta" ||
    request.nextUrl.pathname.startsWith("/cuenta/") ||
    request.nextUrl.pathname === "/seguridad/admin-mfa";
  const isSensitivePath =
    isConsolePath ||
    isPrivatePagePath ||
    ["/api/admin", "/api/account", "/api/orders", "/api/checkout", "/api/auth"].some(
      (path) => request.nextUrl.pathname === path || request.nextUrl.pathname.startsWith(`${path}/`)
    );
  const path = request.nextUrl.pathname;
  const internal = ["/login", "/recuperar", "/restablecer", "/auth/callback", "/seguridad/admin-mfa",
    "/api/admin", "/api/auth", "/api/cron", "/api/security"].some(
    (prefix) => path === prefix || path.startsWith(prefix + "/")
  );
  const paymentNotification = ["/api/webhooks/mercadopago", "/api/payments/mercadopago/webhook"].includes(path);
  if (maintenanceMode && !isConsolePath && !isLegacyAdminPath && !internal && !paymentNotification) {
    const headers = { "Retry-After": "3600" };
    const response = path.startsWith("/api/") || !["GET", "HEAD"].includes(request.method)
      ? NextResponse.json({ error: "Tienda en mantenimiento. Los pedidos y pagos están pausados.", code: "STORE_MAINTENANCE" }, { status: 503, headers })
      : new NextResponse(request.method === "HEAD" ? null : maintenanceHtml, {
          status: 503,
          headers: { ...headers, "Content-Type": "text/html; charset=utf-8" }
        });
    return applySecurityHeaders(response, true, true);
  }

  const isApiMutation =
    request.nextUrl.pathname.startsWith("/api/") && !["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase());
  const isApiRequest = request.nextUrl.pathname.startsWith("/api/");
  const isExternalWebhook =
    request.nextUrl.pathname === "/api/webhooks/mercadopago" ||
    request.nextUrl.pathname === "/api/payments/mercadopago/webhook" ||
    request.nextUrl.pathname === "/api/whatsapp/webhook";

  if (isApiRequest && !isExternalWebhook && request.method.toUpperCase() !== "OPTIONS") {
    const burstLimit = rateLimit(getRequestKey(request, "api-gateway-burst"), 30, 10_000);
    const minuteLimit = rateLimit(getRequestKey(request, "api-gateway-minute"), 180, 60_000);
    const blocked = !burstLimit.ok ? burstLimit : !minuteLimit.ok ? minuteLimit : null;
    if (blocked) {
      return applySecurityHeaders(
        NextResponse.json(
          { ok: false, code: "RATE_LIMITED", message: "Hiciste demasiadas solicitudes. Esperá un momento y volvé a intentar." },
          { status: 429, headers: retryAfterHeaders(blocked) }
        ),
        false,
        true
      );
    }
  }

  if (isApiMutation && !isExternalWebhook && !isTrustedMutationRequest(request)) {
    return applySecurityHeaders(
      NextResponse.json({ ok: false, message: "Origen de solicitud no permitido." }, { status: 403 }),
      false,
      true
    );
  }

  if (isLegacyAdminPath) {
    const url = request.nextUrl.clone();
    url.pathname = `${adminConsolePath}${request.nextUrl.pathname.replace(/^\/admin/, "")}`;
    return applySecurityHeaders(NextResponse.redirect(url), true, true);
  }

  const hasSupabaseSessionCookie = request.cookies
    .getAll()
    .some(({ name }) => /^sb-.*-auth-token(?:\.\d+)?$/.test(name));
  if (requiresAuthenticatedPage && !hasSupabaseSessionCookie) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
    return applySecurityHeaders(NextResponse.redirect(url), true, true);
  }

  if (!supabaseUrl || !supabaseAnonKey || /^<.*>$/.test(supabaseAnonKey)) {
    return applySecurityHeaders(response, isConsolePath || isPrivatePagePath, isSensitivePath);
  }

  const rememberPreference = request.cookies.get("fzac-auth-remember")?.value;
  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      get(name: string) {
        return request.cookies.get(name)?.value;
      },
      set(name: string, value: string, options: CookieOptions) {
        const effectiveOptions =
          rememberPreference === "0" && value
            ? (() => {
                const sessionOptions = { ...options };
                delete sessionOptions.maxAge;
                delete sessionOptions.expires;
                return sessionOptions;
              })()
            : options;
        request.cookies.set({ name, value, ...effectiveOptions });
        response = NextResponse.next({ request });
        response.cookies.set({ name, value, ...effectiveOptions });
      },
      remove(name: string, options: CookieOptions) {
        request.cookies.set({ name, value: "", ...options });
        response = NextResponse.next({ request });
        response.cookies.set({ name, value: "", ...options });
      }
    }
  });

  const { data: { user } } = await supabase.auth.getUser();
  if (requiresAuthenticatedPage && !user) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    url.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
    return applySecurityHeaders(NextResponse.redirect(url), true, true);
  }
  return applySecurityHeaders(response, isConsolePath || isPrivatePagePath, isSensitivePath);
}

export const config = {
  matcher: ["/((?!api/health|_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"]
};
