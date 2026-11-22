const form = document.querySelector("#sign-in-form");
const email = document.querySelector("#email");
const password = document.querySelector("#password");
const remember = document.querySelector("#remember");
const passwordToggle = document.querySelector(".password-toggle");
const status = document.querySelector("#form-status");
const loginRememberStorageKey = "fleetflow-remember-until";

passwordToggle.addEventListener("click", () => {
  const showPassword = password.type === "password";
  password.type = showPassword ? "text" : "password";
  passwordToggle.classList.toggle("password-visible", showPassword);
  passwordToggle.setAttribute("aria-label", showPassword ? "Hide password" : "Show password");
  passwordToggle.setAttribute("aria-pressed", String(showPassword));
});

function setError(input, message) {
  const group = input.closest(".field-group");
  group.classList.toggle("has-error", Boolean(message));
  group.querySelector(".field-error").textContent = message;
}

function validate() {
  let valid = true;
  const cleanEmail = email.value.trim();

  if (!cleanEmail) {
    setError(email, "Enter your email address.");
    valid = false;
  } else if (!email.validity.valid) {
    setError(email, "Enter a valid email address.");
    valid = false;
  } else {
    setError(email, "");
  }

  if (!password.value) {
    setError(password, "Enter your password.");
    valid = false;
  } else if (password.value.length < 6) {
    setError(password, "Your password must have at least 6 characters.");
    valid = false;
  } else {
    setError(password, "");
  }

  return valid;
}

[email, password].forEach((input) => {
  input.addEventListener("input", () => {
    if (input.closest(".field-group").classList.contains("has-error")) validate();
  });
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  status.classList.remove("error");
  status.textContent = "";

  if (!validate()) {
    form.querySelector(".has-error input").focus();
    return;
  }

  const button = form.querySelector(".sign-in-button");
  button.disabled = true;
  button.querySelector("span").textContent = "Signing in...";

  window.supabaseReady
    .then(async (supabaseClient) => {
      if (!supabaseClient) {
        throw new Error("Unable to connect to the secure sign-in service.");
      }

      const { data, error } = await supabaseClient.auth.signInWithPassword({
        email: email.value.trim(),
        password: password.value,
      });

      if (error) throw error;
      window.supabaseAuth.staff = await window.supabaseAuth.loadStaff().catch(() => null);
      if (!window.supabaseAuth.staff) {
        await window.supabaseAuth.signOut();
        throw new Error("This account does not have staff access. Ask an admin to grant it on the Staff page.");
      }

      if (remember.checked) {
        localStorage.setItem(loginRememberStorageKey, String(Date.now() + 30 * 24 * 60 * 60 * 1000));
      } else {
        localStorage.removeItem(loginRememberStorageKey);
      }

      status.textContent = "Signed in. Opening your dashboard...";
      window.setTimeout(() => { window.location.href = "pages/dashboard.html"; }, 300);
    })
    .catch((error) => {
      status.classList.add("error");
      status.textContent = error.message || "We could not sign you in. Please try again.";
      button.disabled = false;
      button.querySelector("span").textContent = "Sign in";
    });
});

const authError = new URLSearchParams(window.location.search).get("auth");
if (authError === "unauthorized") {
  status.classList.add("error");
  status.textContent = "This account does not have staff access. Ask an admin to grant it on the Staff page.";
}
