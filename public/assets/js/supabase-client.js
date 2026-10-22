/* global supabase */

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

  window.supabaseClient = client;
  window.dispatchEvent(new CustomEvent("supabase:ready", { detail: { client } }));
  return client;
}

window.supabaseReady = initialiseSupabase().catch((error) => {
  console.error("Supabase could not be initialised:", error.message);
  return null;
});
