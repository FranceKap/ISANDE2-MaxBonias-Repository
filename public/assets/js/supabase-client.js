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

  const { url, key } = await response.json();
  if (!url || !key) {
    throw new Error("Supabase URL or browser key is missing from .env.");
  }

  const client = window.supabase.createClient(url, key, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  });

  // Access is decided by an active staff profile in the database (see my_staff()),
  // which is the same rule row-level security enforces on every table.
  async function loadStaff() {
    const { data, error } = await client.rpc("my_staff");
    if (error) throw new Error(error.message);
    return data || null;
  }

  window.supabaseClient = client;
  window.supabaseAuth = {
    staff: null,
    get isAdmin() { return this.staff?.role === "admin"; },
    loadStaff,
    async signOut() {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw error;
    },
  };

  const { data: { session } } = await client.auth.getSession();
  let staff = null;
  if (session) {
    try { staff = await loadStaff(); } catch { staff = null; }
  }
  window.supabaseAuth.staff = staff;

  if (isProtectedPage && !staff) {
    if (session) await client.auth.signOut({ scope: "local" });
    window.location.replace(session ? `${loginPath}?auth=unauthorized` : loginPath);
  } else if (!isProtectedPage && staff && hasRememberedLogin()) {
    window.location.replace("pages/dashboard.html");
  } else if (!isProtectedPage && session) {
    await client.auth.signOut({ scope: "local" });
  }

  if (isProtectedPage && staff) applyStaffToPage(staff);

  window.dispatchEvent(new CustomEvent("supabase:ready", { detail: { client } }));
  return client;
}

// Show the signed-in staff member and hide admin-only controls for other roles.
// (Hiding is a convenience; the database rejects non-admin changes regardless.)
function applyStaffToPage(staff) {
  const roleLabel = { admin: "Admin", manager: "Manager", finance: "Finance" }[staff.role] || staff.role;
  const apply = () => {
    for (const el of document.querySelectorAll(".user-name")) el.textContent = `${staff.username} · ${roleLabel}`;
    for (const el of document.querySelectorAll(".user-avatar")) el.textContent = (staff.username || "?").trim().charAt(0).toUpperCase();
    if (staff.role !== "admin") for (const el of document.querySelectorAll("[data-admin-only]")) el.hidden = true;
    const greeting = document.querySelector("#greeting");
    if (greeting) greeting.dataset.name = staff.username;
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
  else apply();
}

window.supabaseReady = initialiseSupabase().catch((error) => {
  console.error("Supabase could not be initialised:", error.message);
  return null;
});
