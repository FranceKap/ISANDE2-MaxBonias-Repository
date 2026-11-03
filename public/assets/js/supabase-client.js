/* global supabase */

const isProtectedPage = window.location.pathname.includes("/pages/");
const loginPath = isProtectedPage ? "../Login.html" : "Login.html";
const rememberStorageKey = "fleetflow-remember-until";

function hasRememberedLogin() {
  const rememberedUntil = Number(localStorage.getItem(rememberStorageKey));
  if (!rememberedUntil || rememberedUntil <= Date.now()) {
    localStorage.removeItem(rememberStorageKey);
    return false;
  }
  return true;
}

async function initialiseSupabase() {
  if (!window.supabase?.createClient) {
    throw new Error("The Supabase browser library could not be loaded.");
  }

  const response = await fetch("/api/supabase-config", { cache: "no-store" });
  if (!response.ok) {
    throw new Error("The Supabase configuration is unavailable. Run the project with npm run dev.");
  }

  const { url, key, allowedAdminEmail } = await response.json();
  if (!url || !key || !allowedAdminEmail) {
    throw new Error("Supabase URL, browser key, or allowed admin email is missing from .env.");
  }

  const client = window.supabase.createClient(url, key, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  });

  window.supabaseClient = client;
  window.supabaseAuth = {
    allowedAdminEmail,
    isAllowedUser(user) {
      return user?.email?.trim().toLowerCase() === allowedAdminEmail;
    },
    async signOut() {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw error;
    },
  };

  const { data: { session } } = await client.auth.getSession();
  const hasAllowedSession = Boolean(session && window.supabaseAuth.isAllowedUser(session.user));

  if (isProtectedPage && !hasAllowedSession) {
    if (session) await client.auth.signOut({ scope: "local" });
    window.location.replace(session ? `${loginPath}?auth=unauthorized` : loginPath);
  } else if (!isProtectedPage && session && hasRememberedLogin()) {
    window.location.replace("pages/dashboard.html");
  } else if (!isProtectedPage && session) {
    await client.auth.signOut({ scope: "local" });
  }

  window.dispatchEvent(new CustomEvent("supabase:ready", { detail: { client } }));
  return client;
}

window.supabaseReady = initialiseSupabase().catch((error) => {
  console.error("Supabase could not be initialised:", error.message);
  return null;
});
