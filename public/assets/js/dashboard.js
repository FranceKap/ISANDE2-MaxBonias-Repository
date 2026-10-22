const MANILA_TIME_ZONE = "Asia/Manila";
const layout = document.querySelector("#dashboard-layout");
const sidebar = document.querySelector("#sidebar");
const scrim = document.querySelector("#mobile-scrim");
const desktopToggle = document.querySelector(".desktop-toggle");
const mobileMenu = document.querySelector("#mobile-menu");

function getManilaHour() {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: MANILA_TIME_ZONE,
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(new Date()).find((part) => part.type === "hour");
  return Number(hour.value);
}

function updatePhilippineTime() {
  const now = new Date();
  document.querySelector("#ph-time").textContent = new Intl.DateTimeFormat("en-PH", {
    timeZone: MANILA_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(now);

  const hour = getManilaHour();
  const partOfDay = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  document.querySelector("#greeting").textContent = `Good ${partOfDay}, Bwent!`;
}

function setDesktopSidebar(collapsed) {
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
desktopToggle.addEventListener("click", () => setDesktopSidebar(!layout.classList.contains("sidebar-collapsed")));
mobileMenu.addEventListener("click", () => setMobileSidebar(!sidebar.classList.contains("mobile-open")));
scrim.addEventListener("click", () => setMobileSidebar(false));
