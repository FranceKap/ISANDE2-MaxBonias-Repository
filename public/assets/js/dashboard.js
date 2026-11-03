const MANILA_TIME_ZONE = "Asia/Manila";
const layout = document.querySelector("#dashboard-layout");
const sidebar = document.querySelector("#sidebar");
const scrim = document.querySelector("#mobile-scrim");
const desktopToggle = document.querySelector(".desktop-toggle");
const mobileMenu = document.querySelector("#mobile-menu");
const timeDisplay = document.querySelector("#ph-time");
const greeting = document.querySelector("#greeting");
const trackerUpdated = document.querySelector("#tracker-updated");
const logoutButton = document.querySelector(".logout-button");
const userName = document.querySelector(".user-name");
const userAvatar = document.querySelector(".user-avatar");

function getManilaHour() {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIME_ZONE,
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date()).find((part) => part.type === "hour");
  return Number(hour.value);
}

function updatePhilippineTime() {
  if (!timeDisplay) return;

  const now = new Date();
  timeDisplay.textContent = new Intl.DateTimeFormat("en-PH", {
    timeZone: MANILA_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(now);

  if (!greeting) return;
  const hour = getManilaHour();
  const partOfDay = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  document.querySelector("#greeting").textContent = `Good ${partOfDay}, Ping!`;
}

function setDesktopSidebar(collapsed) {
  if (!layout || !desktopToggle) return;

  layout.classList.toggle("sidebar-collapsed", collapsed);
  desktopToggle.setAttribute("aria-expanded", String(!collapsed));
  desktopToggle.setAttribute("aria-label", collapsed ? "Expand sidebar" : "Collapse sidebar");
  try {
    localStorage.setItem("sidebar-collapsed", String(collapsed));
  } catch {
    // The dashboard still works if browser storage is unavailable.
  }
}

function setMobileSidebar(open) {
  if (!sidebar || !scrim || !mobileMenu) return;

  sidebar.classList.toggle("mobile-open", open);
  scrim.classList.toggle("mobile-visible", open);
  mobileMenu.setAttribute("aria-expanded", String(open));
  mobileMenu.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
}

updatePhilippineTime();
window.setInterval(updatePhilippineTime, 1000);

try {
  if (localStorage.getItem("sidebar-collapsed") === "true") setDesktopSidebar(true);
} catch {
  // Browser storage can be unavailable when opening a local file directly.
}
desktopToggle?.addEventListener("click", () => setDesktopSidebar(!layout.classList.contains("sidebar-collapsed")));
mobileMenu?.addEventListener("click", () => setMobileSidebar(!sidebar.classList.contains("mobile-open")));
scrim?.addEventListener("click", () => setMobileSidebar(false));

window.supabaseReady?.then(async (supabaseClient) => {
  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session || !window.supabaseAuth.isAllowedUser(session.user)) return;

  const displayName = session.user.user_metadata?.full_name || session.user.email.split("@")[0];
  if (userName) userName.textContent = displayName;
  if (userAvatar) userAvatar.textContent = displayName.charAt(0).toUpperCase();
});

logoutButton?.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    await window.supabaseReady;
    await window.supabaseAuth.signOut();
    window.location.replace("../Login.html");
  } catch (error) {
    logoutButton.disabled = false;
    console.error("Could not sign out:", error);
  }
});
